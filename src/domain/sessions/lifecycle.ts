import { randomUUID } from 'node:crypto';
import { hydrate, newView } from './state.js';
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
} from './types.js';

export type Runtime = {
  process: PiRuntime;
  generation: string;
  view: SessionView;
  turnId: string | null;
  dialogTimer?: ReturnType<typeof setTimeout>;
  promptTimes: Array<number>;
};

interface LifecycleHooks {
  assertOpen(): void;
  required(id: string): Session;
  profileFor(session: Session): AgentProfile | null;
  onEvent(id: string, runtime: Runtime, event: PiEvent): void;
  exited(id: string, runtime: Runtime, error: string): void;
  runtimeFailure(id: string, runtime: Runtime, error: string): void;
  status(id: string, runtime: Runtime): void;
  publish(id: string, update: SessionUpdate): void;
  sequence(id: string): number;
}

export class SessionLifecycle {
  readonly runtimes = new Map<string, Runtime>();
  readonly openings = new Map<string, Promise<Snapshot>>();
  readonly stopping = new Set<string>();
  readonly offlineFeedback = new Map<string, Pick<SessionView, 'error' | 'editor_text'>>();

  constructor(
    private readonly dependencies: SessionsDependencies,
    private readonly hooks: LifecycleHooks,
  ) {}

  snapshot = (id: string): Snapshot => {
    const runtime = this.runtimes.get(id);
    const view = runtime?.view ?? {
      ...this.dependencies.transcripts.read(this.hooks.required(id)),
      ...this.offlineFeedback.get(id),
    };
    const queue = {
      ...view.queue,
      followUp: [...view.queue.followUp, ...this.dependencies.repository.queuedWebMessages(id)],
    };
    return { sequence: this.hooks.sequence(id), view: structuredClone({ ...view, queue }) };
  };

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
    const original = this.hooks.required(id);
    const profile = this.hooks.profileFor(original);
    const { metadata, saved } = this.prepareTranscript(original);
    try {
      const runtime = this.spawnRuntime(metadata, profile, options);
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
    const file = this.dependencies.transcripts.create(id, piId);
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
      view: newView(metadata.status === 'interrupted'),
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
    if (original.session_file || !metadata.session_file) return;
    this.dependencies.transcripts.removeCreated(metadata.session_file);
    if (this.dependencies.repository.get(metadata.id))
      this.dependencies.repository.update(metadata.id, { session_file: null, pi_session_id: null });
  }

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
