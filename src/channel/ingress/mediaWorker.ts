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
  // Wake the ingress scanner; this must not start a turn directly.
  onSettled?(eventId: number): void;
}

export type MediaPrepareResult =
  | { ok: true }
  | {
      error: 'busy' | 'already_reserved' | 'forbidden_or_stale';
    };

export interface MediaWorker {
  prepare(eventId: number): MediaPrepareResult;
  recover(): Promise<void>;
  cleanup(eventId: number): Promise<void>;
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
  constructor(readonly dependencies: MediaWorkerDependencies) {}

  clean(eventId: number): void {
    const { repository, authority, files } = this.dependencies;
    repository.transaction(() => {
      const event = repository.getEvent(eventId);
      if (!event) return;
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

  async flush(): Promise<void> {
    await Promise.allSettled([...this.jobs.values()].map((job) => job.done));
    const failure = this.failure;
    this.failure = null;
    if (failure) throw failure;
  }

  async cleanup(eventId: number): Promise<void> {
    const job = this.jobs.get(eventId);
    const event = this.dependencies.repository.getEvent(eventId);
    if (job && event?.state === 'preparing' && this.dependencies.authority.authorize(event)) return;
    job?.controller.abort();
    await job?.done;
    this.clean(eventId);
  }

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

export function createMediaWorker(dependencies: MediaWorkerDependencies): MediaWorker {
  const owner = new MediaOwner(dependencies);
  return {
    prepare: (id) => owner.prepare(id),
    recover: () => owner.recover(),
    cleanup: (id) => owner.cleanup(id),
    flush: () => owner.flush(),
  };
}
