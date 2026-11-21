import { randomBytes, randomUUID } from 'node:crypto';

import { hydrate, newView } from './state.ts';

import type {
  AgentProfile,
  PiEvent,
  PiRuntime,
  RpcData,
  Session,
  SessionsDependencies,
  SessionUpdate,
  SessionView,
  Snapshot,
} from './types.ts';

export type Runtime = {
  process: PiRuntime;
  generation: string;
  view: SessionView;
  turnId: string | null;
  pendingModelChanges?: number;
  dialogTimer?: ReturnType<typeof setTimeout>;
  promptTimes: Array<number>;
};

interface LifecycleHooks {
  /**
   * Reject startup after the service has closed.
   * @throws An error when the service is closed.
   */
  assertOpen(): void;

  /**
   * Require persisted metadata for a session.
   * @param id - The session ID.
   * @returns The persisted session.
   * @throws An error if the session does not exist.
   */
  required(id: string): Session;

  /**
   * Resolve an active owning agent.
   * @param session - The session whose owner is required.
   * @returns The active profile, or null when supported by the adapter.
   * @throws An error for an unavailable owner.
   */
  profileFor(session: Session): AgentProfile | null;

  /**
   * Apply a runtime event to session and turn state.
   * @param id - The session ID.
   * @param runtime - The emitting runtime.
   * @param event - The runtime event.
   */
  onEvent(id: string, runtime: Runtime, event: PiEvent): void;

  /**
   * Handle a runtime exit.
   * @param id - The session ID.
   * @param runtime - The exiting runtime.
   * @param error - The exit description.
   */
  exited(id: string, runtime: Runtime, error: string): void;

  /**
   * Record a runtime failure without assuming safe replay.
   * @param id - The session ID.
   * @param runtime - The failing runtime.
   * @param error - The failure description.
   */
  runtimeFailure(id: string, runtime: Runtime, error: string): void;

  /**
   * Persist the current runtime status.
   * @param id - The session ID.
   * @param runtime - The runtime holding the display status.
   */
  status(id: string, runtime: Runtime): void;

  /**
   * Publish a sequenced session update.
   * @param id - The session ID.
   * @param update - The update to deliver.
   */
  publish(id: string, update: SessionUpdate): void;

  /**
   * Read the latest published session sequence.
   * @param id - The session ID.
   * @returns The current notification sequence.
   */
  sequence(id: string): number;
}

export class SessionLifecycle {
  readonly runtimes = new Map<string, Runtime>();

  readonly openings = new Map<string, Promise<Snapshot>>();

  readonly stopping = new Set<string>();

  readonly offlineFeedback = new Map<string, Pick<SessionView, 'error' | 'editor_text'>>();

  /**
   * Create runtime lifecycle state backed by session dependencies and hooks.
   * @param dependencies - The persistence, transcript, and process adapters.
   * @param hooks - The service callbacks used during startup and shutdown.
   */
  constructor(
    private readonly dependencies: SessionsDependencies,
    private readonly hooks: LifecycleHooks,
  ) {}

  /**
   * Clone live or persisted session state and include queued web prompts.
   * @param id - The session ID.
   * @returns The current view and notification sequence.
   * @throws An error if the offline session or transcript cannot be read.
   */
  snapshot = (id: string): Snapshot => {
    const runtime = this.runtimes.get(id);
    const view = runtime?.view ?? {
      ...this.dependencies.transcripts.read(this.hooks.required(id)),
      ...this.offlineFeedback.get(id),
    };
    const queuedTurns = this.dependencies.repository.queuedWebTurns(id);
    const queue = {
      ...view.queue,
      followUp: [...view.queue.followUp, ...queuedTurns.map((turn) => turn.message)],
    };

    return {
      sequence: this.hooks.sequence(id),
      view: structuredClone({ ...view, queue, queued_turns: queuedTurns }),
    };
  };

  /**
   * Reuse or start one runtime per session, sharing concurrent startup.
   * @param id - The session ID.
   * @param options - The optional runtime identity.
   * @returns The opened session snapshot.
   * @throws An error when closed, stopping, invalid, unavailable, or unable to start safely.
   */
  open = (id: string, options: { identity?: string } = {}): Promise<Snapshot> => {
    this.hooks.assertOpen();
    if (this.stopping.has(id)) return Promise.reject(new Error('Session is stopping'));

    const pending = this.openings.get(id);

    if (pending) return pending;

    if (this.runtimes.has(id)) return Promise.resolve(this.snapshot(id));

    const promise = Promise.resolve()
      .then(() => this.start(id, options))
      .finally(() => this.openings.delete(id));

    this.openings.set(id, promise);

    return promise;
  };

  private async start(id: string, options: { identity?: string }): Promise<Snapshot> {
    if (this.stopping.has(id)) throw new Error('Session is stopping');

    const original = this.hooks.required(id);
    const profile = this.hooks.profileFor(original);
    const { metadata, saved } = this.prepareTranscript(original);

    try {
      const runtime = this.spawnRuntime(metadata, profile, options, saved);

      await this.discover(metadata, runtime, saved);
      this.offlineFeedback.delete(id);
      this.hooks.status(id, runtime);
      this.hooks.publish(id, { type: 'snapshot', snapshot: this.snapshot(id) });

      return this.snapshot(id);
    } catch (error) {
      await this.cleanupStartup(original, metadata);
      throw error;
    }
  }

  private prepareTranscript(metadata: Session): { metadata: Session; saved?: SessionView } {
    if (!/^[A-Za-z0-9_-]{12}$/.test(metadata.id)) throw new Error('Invalid session metadata');

    if (!metadata.session_file) return { metadata: this.createTranscript(metadata.id) };

    const file = this.dependencies.transcripts.validate(metadata.session_file, metadata.source);
    const saved = this.dependencies.transcripts.read({ ...metadata, session_file: file });
    const busy = [...this.runtimes.keys()].some(
      (id) => id !== metadata.id && this.dependencies.repository.get(id)?.session_file === file,
    );

    if (busy) throw new Error('Session file is already open');

    return {
      metadata: this.dependencies.repository.update(metadata.id, {
        session_file: file,
        pi_session_id: metadata.pi_session_id ?? saved.session_id,
      }),
      saved,
    };
  }

  private createTranscript(id: string): Session {
    const piId = randomUUID();
    // The original filename can still belong to an archived transcript after reset.
    const file = this.dependencies.transcripts.create(randomBytes(9).toString('base64url'), piId);

    try {
      return this.dependencies.repository.update(id, { session_file: file, pi_session_id: piId });
    } catch (error) {
      this.dependencies.transcripts.removeCreated(file);
      throw error;
    }
  }

  private spawnRuntime(
    metadata: Session,
    profile: AgentProfile | null,
    options: { identity?: string },
    saved?: SessionView,
  ): Runtime {
    const generation = randomUUID();
    let runtime: Runtime;
    const process = this.dependencies.pi.start({
      session: metadata,
      profile,
      ...this.dependencies.resolveSettings(profile),
      generation,
      identity: options.identity,
      onEvent: (event) => this.hooks.onEvent(metadata.id, runtime, event),
      onExit: (error) => this.hooks.exited(metadata.id, runtime, error),
      onFailure: (error) => this.hooks.runtimeFailure(metadata.id, runtime, error),
    });

    runtime = {
      process,
      generation,
      view: { ...newView(metadata.status === 'interrupted'), ...saved, status: 'starting' },
      turnId: null,
      promptTimes: [],
    };
    this.runtimes.set(metadata.id, runtime);

    return runtime;
  }

  private async discover(metadata: Session, runtime: Runtime, saved?: SessionView): Promise<void> {
    const state = await runtime.process.request({ type: 'get_state' });

    if (!state.success) throw new Error(state.error ?? 'Pi failed to start');

    const discovered = state.data ?? {};

    this.validateDiscovery(metadata, discovered);

    const messagesPending = saved ? null : runtime.process.request({ type: 'get_messages' });

    void this.discoverCommands(metadata.id, runtime);

    const messages = await messagesPending;

    if (messages && !messages.success)
      throw new Error(messages.error ?? 'Pi failed to load messages');

    runtime.view = hydrate(runtime.view, saved?.messages ?? messages?.data?.messages ?? [], {
      ...discovered,
      sessionFile: metadata.session_file,
      sessionId: metadata.pi_session_id ?? discovered.sessionId,
    });

    if (saved?.token_usage)
      runtime.view.token_usage = {
        ...saved.token_usage,
        context_limit: runtime.view.token_usage?.context_limit ?? null,
        rotation_limit: runtime.view.token_usage?.rotation_limit ?? null,
      };
  }

  private validateDiscovery(metadata: Session, discovered: RpcData): void {
    if (
      discovered.sessionFile &&
      this.dependencies.transcripts.validate(discovered.sessionFile, metadata.source) !==
        metadata.session_file
    )
      throw new Error('Pi changed the session transcript identity');

    if (
      discovered.sessionId &&
      metadata.pi_session_id &&
      discovered.sessionId !== metadata.pi_session_id
    )
      throw new Error('Pi changed the session identity');
  }

  private async discoverCommands(id: string, runtime: Runtime): Promise<void> {
    try {
      const response = await runtime.process.request({ type: 'get_commands' });

      if (!response.success) throw new Error(response.error ?? 'Pi rejected the request');

      runtime.view = {
        ...runtime.view,
        commands: response.data?.commands ?? [],
        commands_error: null,
      };
      this.hooks.publish(id, { type: 'commands_ready', commands: runtime.view.commands });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Pi did not respond';

      runtime.view = {
        ...runtime.view,
        commands: [],
        commands_error: `Command discovery failed: ${message}`,
      };
      this.hooks.publish(id, { type: 'commands_failed', error: runtime.view.commands_error! });
    }
  }

  private async cleanupStartup(original: Session, metadata: Session): Promise<void> {
    const active = this.runtimes.get(metadata.id);

    if (active) {
      await active.process.stop();
      this.runtimes.delete(metadata.id);
    }

    if (this.stopping.has(metadata.id) || original.session_file || !metadata.session_file) return;

    this.dependencies.transcripts.removeCreated(metadata.session_file);
    if (this.dependencies.repository.get(metadata.id))
      this.dependencies.repository.update(metadata.id, { session_file: null, pi_session_id: null });
  }

  /**
   * Wait for pending startup and confirm process shutdown before removing runtime state.
   * @param id - The session ID.
   * @throws An error if process shutdown cannot be confirmed.
   */
  stopRuntime = async (id: string): Promise<void> => {
    const pending = this.openings.get(id);

    if (pending) {
      try {
        await pending;
      } catch {
        /* Startup already reports and cleans up its failure. */
      }
    }

    const runtime = this.runtimes.get(id);

    if (!runtime) return;

    clearTimeout(runtime.dialogTimer);
    await runtime.process.stop();
    if (this.runtimes.get(id) === runtime) this.runtimes.delete(id);
  };
}
