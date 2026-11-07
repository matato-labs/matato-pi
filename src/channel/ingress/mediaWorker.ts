import { assertMediaActive, prepareMediaInput } from './mediaIngress.ts';

import { MediaError, mediaLimits } from './mediaTypes.ts';

import type {
  MediaAuthority,
  MediaConnection,
  MediaEvent,
  MediaFiles,
  MediaInput,
  MediaRepository,
  MediaTransport,
} from './mediaTypes.ts';

export interface MediaWorkerDependencies {
  repository: MediaRepository;
  authority: MediaAuthority;
  files: MediaFiles;
  transport: MediaTransport;

  /**
   * Wakes the ingress scanner after preparation; never starts a turn directly.
   * @param eventId - Event whose preparation settled.
   */
  onSettled?(eventId: number): void;
}

export type MediaPrepareResult =
  | { ok: true }
  | {
      error: 'busy' | 'already_reserved' | 'forbidden_or_stale';
    };

export interface MediaWorker {
  /**
   * Reserves and launches bounded media preparation synchronously.
   * @param eventId - Pending event ID.
   * @returns Reservation success or busy, already reserved or stale authority state.
   * @throws {Error} If reservation persistence fails.
   */
  prepare(eventId: number): MediaPrepareResult;

  /**
   * Aborts jobs, marks interrupted preparations failed and retries cleanup.
   * @returns Resolves after recovery and cleanup.
   * @throws {Error} If persistence fails.
   */
  recover(): Promise<void>;

  /**
   * Aborts stale work and reclaims only unretained artifact candidates.
   * @param eventId - Event ID to clean.
   * @returns Resolves after cleanup; active authorized preparation is left alone.
   * @throws {Error} If job persistence or cleanup persistence fails.
   */
  cleanup(eventId: number): Promise<void>;

  /**
   * Waits for current preparation jobs and reports sanitized persistence failures.
   * @returns Resolves after current jobs settle.
   * @throws {MediaError} If a job's durable state could not be persisted.
   */
  flush(): Promise<void>;
}

interface MediaJob {
  controller: AbortController;
  done: Promise<void>;
}

type Preparation = { input: MediaInput; retained: Array<string> };

class MediaOwner implements MediaWorker {
  readonly jobs = new Map<number, MediaJob>();
  recovery: Promise<void> | null = null;
  failure: MediaError | null = null;

  /**
   * Creates the bounded media preparation and artifact ownership service.
   * @param dependencies - Repository, authority, storage, transport and settlement callback.
   */
  constructor(readonly dependencies: MediaWorkerDependencies) {}

  /**
   * Clears revoked prepared input and reclaims unretained files transactionally.
   * @param eventId - Event whose artifact markers are checked.
   * @throws {Error} If cleanup persistence fails.
   */
  clean(eventId: number): void {
    const { repository, authority, files } = this.dependencies;

    repository.transaction(() => {
      const event = repository.getEvent(eventId);

      // Deletion preserves candidate files too, including during drain and recovery.
      if (!event || event.error === 'Bot deleted') return;

      const revoked = event.state === 'cancelled' || !authority.authorize(event);
      const artifacts = { ...event.mediaArtifacts };

      if (revoked) repository.updateEvent(eventId, { preparedInput: null });

      for (const [id, retained] of Object.entries(artifacts)) {
        if (retained) continue;

        try {
          files.delete(id);
          delete artifacts[id];
        } catch {
          // Failed deletion remains owned and is retried during recovery.
        }
      }

      repository.updateEvent(eventId, { mediaArtifacts: artifacts });
    });
  }

  /**
   * Records candidate ownership before file creation for the current job only.
   * @param eventId - Preparing event ID.
   * @param job - Active job that owns the registration.
   * @param artifact - Opaque candidate artifact ID.
   * @throws {MediaError} If the job is cancelled, replaced or unauthorized.
   */
  register(eventId: number, job: MediaJob, artifact: string): void {
    const { repository, authority } = this.dependencies;

    assertMediaActive(job.controller.signal);
    repository.transaction(() => {
      const event = repository.getEvent(eventId);

      if (
        this.jobs.get(eventId) !== job ||
        event?.state !== 'preparing' ||
        !authority.authorize(event)
      ) {
        throw new MediaError('preparation_interrupted');
      }
      repository.updateEvent(eventId, {
        mediaArtifacts: { ...event.mediaArtifacts, [artifact]: false },
      });
    });
  }

  /**
   * Publishes input and retained ownership only for the current authorized job.
   * @param eventId - Preparing event ID.
   * @param job - Job attempting to publish its outcome.
   * @param result - Prepared input and retained IDs, or null for failure.
   * @throws {Error} If outcome persistence fails.
   */
  record(eventId: number, job: MediaJob, result: Preparation | null): void {
    const { repository, authority } = this.dependencies;

    repository.transaction(() => {
      const event = repository.getEvent(eventId);

      if (!event || event.state !== 'preparing' || this.jobs.get(eventId) !== job) return;
      if (!authority.authorize(event)) {
        repository.updateEvent(eventId, { state: 'cancelled', preparedInput: null });

        return;
      }
      if (!result || job.controller.signal.aborted) {
        repository.updateEvent(eventId, {
          state: 'media_failed',
          preparedInput: null,
          error: 'Attachment processing failed; no agent turn was started.',
        });

        return;
      }

      const artifacts = { ...event.mediaArtifacts };

      for (const id of result.retained) artifacts[id] = true;

      repository.updateEvent(eventId, {
        state: 'pending',
        preparedInput: result.input,
        mediaArtifacts: artifacts,
        error: null,
      });
    });
    this.clean(eventId);
  }

  /**
   * Runs one bounded preparation and records only sanitized failure state.
   * @param event - Reserved source event snapshot.
   * @param connection - Authorized connection snapshot.
   * @param job - Owning job with cancellation and completion state.
   * @returns Resolves after outcome persistence and settlement notification.
   * @throws {Error} If persistence or settlement notification fails.
   */
  async run(event: MediaEvent, connection: MediaConnection, job: MediaJob): Promise<void> {
    const { files, transport } = this.dependencies;
    const timer = setTimeout(() => job.controller.abort(), mediaLimits.preparationMilliseconds);
    let result: Preparation | null = null;

    try {
      result = await prepareMediaInput({
        connection,
        event: event.payload,
        files,
        transport,
        signal: job.controller.signal,
        register: (id) => this.register(event.id, job, id),
      });
    } catch {
      // Provider errors can contain credentials. Persist only the fixed failure text.
    } finally {
      clearTimeout(timer);

      try {
        this.record(event.id, job, result);
      } finally {
        if (this.jobs.get(event.id) === job) this.jobs.delete(event.id);
      }

      this.dependencies.onSettled?.(event.id);
    }
  }

  /**
   * Reserves one authorized pending event if worker capacity permits.
   * @param eventId - Pending event ID.
   * @returns Reservation success or a nonfatal refusal reason.
   * @throws {Error} If reservation persistence fails.
   */
  prepare(eventId: number): MediaPrepareResult {
    if (this.recovery || this.jobs.size >= mediaLimits.workers) return { error: 'busy' };

    const { repository, authority } = this.dependencies;

    return repository.transaction(() => {
      const event = repository.getEvent(eventId);

      if (!event || this.jobs.has(eventId) || event.state !== 'pending' || event.preparedInput) {
        return { error: 'already_reserved' };
      }

      const connection = authority.authorize(event);

      if (!connection) return { error: 'forbidden_or_stale' };
      repository.updateEvent(eventId, { state: 'preparing' });

      const job: MediaJob = { controller: new AbortController(), done: Promise.resolve() };

      this.jobs.set(eventId, job);
      job.done = Promise.resolve().then(() => this.run(event, connection, job));
      // Preserve a sanitized persistence error even if the job settles before flush.
      void job.done.catch(() => {
        this.failure = new MediaError('media_persistence_failed');
      });

      return { ok: true };
    });
  }

  /**
   * Waits for current jobs and consumes the stored persistence failure.
   * @returns Resolves when jobs settled successfully.
   * @throws {MediaError} If any preparation persistence failed.
   */
  async flush(): Promise<void> {
    await Promise.allSettled([...this.jobs.values()].map((job) => job.done));

    const failure = this.failure;

    this.failure = null;
    if (failure) throw failure;
  }

  /**
   * Aborts stale preparation and reclaims unretained candidates.
   * @param eventId - Event to clean; active authorized preparation is left alone.
   * @returns Resolves after cleanup.
   * @throws {Error} If owned job or cleanup persistence fails.
   */
  async cleanup(eventId: number): Promise<void> {
    const job = this.jobs.get(eventId);
    const event = this.dependencies.repository.getEvent(eventId);

    if (job && event?.state === 'preparing' && this.dependencies.authority.authorize(event)) return;
    job?.controller.abort();
    await job?.done;
    this.clean(eventId);
  }

  /**
   * Fences preparation, aborts current jobs and retries interrupted-state cleanup.
   * @returns Shared recovery promise.
   * @throws {Error} If preparation or cleanup persistence fails.
   */
  recover(): Promise<void> {
    if (this.recovery) return this.recovery;

    const { repository } = this.dependencies;

    // Set the fence before preparation can enter on another microtask.
    this.recovery = Promise.resolve()
      .then(async () => {
        for (const job of this.jobs.values()) job.controller.abort();

        repository.transaction(() => {
          for (const event of repository.listMediaEvents()) {
            if (event.state !== 'preparing') continue;
            repository.updateEvent(event.id, {
              state: 'media_failed',
              preparedInput: null,
              error: 'Attachment processing was interrupted; not replayed.',
            });
          }
        });
        await this.flush();

        for (const event of repository.listMediaEvents()) this.clean(event.id);
      })
      .finally(() => {
        this.recovery = null;
      });

    return this.recovery;
  }
}

/**
 * Creates one bounded media owner for a database and private file root.
 * @param dependencies - Repository, authority, files, transport and optional notification.
 * @returns Reservation, recovery, cleanup and drain operations.
 */
export function createMediaWorker(dependencies: MediaWorkerDependencies): MediaWorker {
  const owner = new MediaOwner(dependencies);

  return {
    /**
     * Reserves and launches preparation if authority and capacity permit.
     * @param id - Pending event ID.
     * @returns Reservation result.
     * @throws {Error} If persistence fails.
     */
    prepare: (id) => owner.prepare(id),

    /**
     * Aborts jobs and recovers interrupted preparation and file ownership.
     * @returns Resolves after recovery.
     * @throws {Error} If persistence fails.
     */
    recover: () => owner.recover(),

    /**
     * Reclaims unretained candidates without deleting conversation history files.
     * @param id - Event ID.
     * @returns Resolves after cleanup.
     * @throws {Error} If job or cleanup persistence fails.
     */
    cleanup: (id) => owner.cleanup(id),

    /**
     * Waits for current media jobs.
     * @returns Resolves after jobs settle.
     * @throws {MediaError} If preparation persistence failed.
     */
    flush: () => owner.flush(),
  };
}
