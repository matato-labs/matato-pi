import { randomUUID } from 'node:crypto';

import { SessionCatalog } from './catalog.ts';

import { deleteSession } from './deletion.ts';

import { SessionRuntimeController } from './runtime.ts';

import { SessionTurnDispatcher } from './dispatcher.ts';

import { SessionLifecycle } from './lifecycle.ts';

import { SessionStreaming } from './streaming.ts';

import { SessionNotifications } from './notifications.ts';

import { admittedStatuses, unfinishedStatuses, validateTurn } from './turns.ts';

import type {
  CreateSessionOptions,
  Model,
  RegisterSession,
  Session,
  SessionsDependencies,
  SessionsRepository,
  Turn,
  TurnInput,
  TurnPatch,
  TurnStatus,
} from './types.ts';

/** All metadata methods are synchronous; process/turn waiting methods return promises. */
export class SessionsService {
  readonly repo: SessionsRepository;

  private timer?: ReturnType<typeof setInterval>;

  private started = false;

  /**
   * Initialize catalog and runtime coordination and fence turns lost across restarts.
   * @param dependencies - The storage, process, transcript, clock, and observer adapters.
   */
  constructor(private readonly dependencies: SessionsDependencies) {
    this.repo = dependencies.repository;
    this.catalog = new SessionCatalog(dependencies);
    this.runtimeController = new SessionRuntimeController(this, dependencies, this.catalog);
    this.catalogListeners = this.catalog.listeners;
    this.now = this.catalog.now;
    this.changed = this.catalog.changed;
    this.required = this.catalog.required;
    this.profileFor = this.catalog.profileFor;
    this.updateMetadata = (id, patch) => {
      const metadata = this.catalog.updateMetadata(id, patch);
      this.publish(id, { type: 'view_changed' });

      return metadata;
    };
    this.promptActivity = this.catalog.promptActivity;

    const lifecycle = new SessionLifecycle(dependencies, {
      assertOpen: () => this.assertOpen(),
      required: this.required,
      profileFor: this.profileFor,
      onEvent: (id, runtime, event) => this.runtimeController.onEvent(id, runtime, event),
      exited: (id, runtime, error) => this.runtimeController.exited(id, runtime, error),
      runtimeFailure: (id, runtime, error) =>
        this.runtimeController.runtimeFailure(id, runtime, error),
      status: (id, runtime) => this.runtimeController.status(id, runtime),
      publish: this.publish,
      sequence: (id) => this.sequences.get(id) ?? 0,
    });

    this.runtimes = lifecycle.runtimes;
    this.openings = lifecycle.openings;
    this.stopping = lifecycle.stopping;
    this.offlineFeedback = lifecycle.offlineFeedback;
    this.snapshot = lifecycle.snapshot;
    this.open = lifecycle.open;
    this.stopRuntime = lifecycle.stopRuntime;
    this.deleteSession = (id) =>
      deleteSession(id, {
        repository: this.repo,
        lifecycle,
        interrupted: this.interruptSession,
        deleted: this.deleted,
      });
    this.repo.markInterrupted();

    for (const turn of this.repo.pendingTurns())
      if (['dispatching', 'running', 'waiting'].includes(turn.status))
        this.repo.changeTurn(turn.id, {
          status: 'uncertain',
          error: 'Runtime lost after admission; automatic replay disabled',
        });

    if (dependencies.autoStart !== false) this.startScanner();
  }

  /**
   * Request serialized turn dispatch after runtime progress.
   * @param id - The session ID.
   */
  requestDispatch = (id: string): void => this.dispatcher.scheduleDispatch(id);

  /** Mark explicit answer IDs read and refresh metadata for all connected clients. */
  markRead = (id: string, turnIds: Array<string>) => {
    this.required(id);

    if (this.repo.markRead(id, turnIds)) {
      this.changed();
      this.publish(id, { type: 'view_changed' });
    }

    return this.repo.get(id)!;
  };

  readonly runtimeController: SessionRuntimeController;

  private readonly dispatcher = new SessionTurnDispatcher(this, () => this.started);

  readonly streaming = new SessionStreaming();

  private readonly notifications = new SessionNotifications(
    (error) => this.report(error),
    (id, sequence, update) => ({
      change: this.streaming.capture(id, sequence, update, {
        view: this.runtimes.get(id)?.view,
        queued: this.repo.queuedWebMessages(id),
      }),
      metadata: this.streaming.metadata(id, this.repo.get(id)),
    }),
  );

  private readonly catalog: SessionCatalog;

  readonly runtimes: SessionLifecycle['runtimes'];

  readonly openings: SessionLifecycle['openings'];

  dispatches = new Map<string, Promise<void>>();

  dispatchRequested = new Set<string>();

  readonly stopping: SessionLifecycle['stopping'];

  abortBarriers = new Set<string>();

  readonly catalogListeners: SessionCatalog['listeners'];

  sequences = this.notifications.sequences;

  readonly offlineFeedback: SessionLifecycle['offlineFeedback'];

  /**
   * Clone live or persisted session state and include queued web prompts.
   * @param id - The session ID.
   * @returns The current view and notification sequence.
   * @throws An error if the offline session or transcript cannot be read.
   */
  readonly snapshot: SessionLifecycle['snapshot'];

  /**
   * Reuse or start one runtime per session, sharing concurrent startup.
   * @param id - The session ID.
   * @param options - The optional runtime identity.
   * @returns The opened session snapshot.
   * @throws An error when closed, stopping, invalid, unavailable, or unable to start safely.
   */
  readonly open: SessionLifecycle['open'];

  /**
   * Wait for pending startup and confirm process shutdown before removing runtime state.
   * @param id - The session ID.
   * @throws An error if process shutdown cannot be confirmed.
   */
  readonly stopRuntime: SessionLifecycle['stopRuntime'];

  /**
   * Stop and delete a session after reference checks.
   * @param id - The session ID.
   * @throws An error for referenced work, concurrent stopping, or unconfirmed shutdown.
   */
  readonly deleteSession: (id: string) => Promise<void>;

  /** Queue a sequenced update without waiting for subscribers. */
  publish = this.notifications.publish;

  /**
   * Subscribe to bounded, serialized session notifications.
   * @param id - The session ID.
   * @param listener - The callback that receives cloned notifications.
   * @returns A disposer that removes the subscription and queued updates.
   */
  subscribe = this.notifications.subscribe;

  waiters = this.notifications.waiters;

  closed = false;

  /**
   * Read the injected clock as an ISO timestamp.
   * @returns The current ISO timestamp.
   */
  readonly now: SessionCatalog['now'];

  /**
   * Validate and persist display metadata, then notify catalog listeners.
   * @param id - The session ID.
   * @param patch - The name, pin time, or archive time to change.
   * @returns The updated session.
   * @throws An error for an empty name or invalid timestamp; repository errors propagate.
   */
  readonly updateMetadata: SessionCatalog['updateMetadata'];

  /**
   * Allocate a turn ID with the injected generator or random UUID.
   * @returns The new turn ID.
   */
  newTurnId = () => this.dependencies.newTurnId?.() ?? randomUUID();

  /**
   * Forward an asynchronous failure to the optional error observer.
   * @param error - The failure to report.
   */
  report = (error: Error) => this.dependencies.onError?.(error);

  /**
   * Notify catalog listeners and report listener errors.
   */
  readonly changed: SessionCatalog['changed'];

  /**
   * Require persisted session metadata.
   * @param id - The session ID.
   * @returns The stored session.
   * @throws An error if the session does not exist.
   */
  readonly required: SessionCatalog['required'];

  /**
   * Require a durable turn record.
   * @param id - The turn ID.
   * @returns The stored turn.
   * @throws An error if the turn does not exist.
   */
  requiredTurn = (id: string): Turn => {
    const turn = this.repo.getTurn(id);

    if (!turn) throw new Error('Turn not found');

    return turn;
  };

  /**
   * Reject new work after service shutdown begins.
   * @throws An error if the service is closed.
   */
  assertOpen = () => {
    if (this.closed) throw new Error('Sessions service is closed');
  };

  /**
   * Require the session to belong to an active agent.
   * @param session - The persisted session metadata.
   * @returns The active owning agent profile.
   * @throws An error if the agent is missing or archived.
   */
  readonly profileFor: SessionCatalog['profileFor'];

  /**
   * Notify turn waiters, subscribers, and the optional turn observer.
   * @param turn - The updated turn, or null for no change.
   */
  notifyTurn = (turn: Turn | null): void => {
    this.notifications.notifyTurn(turn);
    if (turn) {
      this.dependencies.onTurn?.(turn);
      if (turn.status === 'completed') this.changed();
    }
  };

  /**
   * Persist an expected-state turn change and notify observers.
   * @param id - The turn ID.
   * @param patch - The fields to update.
   * @param expected - The allowed current statuses; defaults to admitted statuses.
   * @returns The repository result, or null when the turn is absent.
   */
  changeTurn = (
    id: string,
    patch: TurnPatch,
    expected: Array<TurnStatus> = admittedStatuses,
  ): Turn | null => {
    const turn = this.repo.changeTurn(id, patch, expected);

    this.notifyTurn(turn);

    return turn;
  };

  /**
   * Record prompt activity and derive a name for unnamed general sessions.
   * @param id - The session ID.
   * @param message - The prompt used to derive a short name.
   * @throws An error if the session does not exist.
   */
  readonly promptActivity: SessionCatalog['promptActivity'];

  /**
   * Resolve the agent standing session, optionally queue a turn, and open its runtime.
   * @param options - The startup identity, start flag, and optional initial turn.
   * @param agentId - The owning agent ID.
   * @returns The existing session with current metadata.
   * @throws An error if closed, missing, archived, invalid, or unable to start.
   */
  create = async (options: CreateSessionOptions, agentId: number): Promise<Session> => {
    this.assertOpen();

    const session = this.repo.forAgent(agentId);

    if (!session) throw new Error('Bot session not found');

    if (options.start !== false || options.turn) this.profileFor(session);

    if (options.turn)
      this.submitTurn(
        session.id,
        options.turn.sourceKey,
        options.turn.sourceKind,
        options.turn.input,
      );

    if (options.start !== false)
      await this.open(session.id, options.identity ? { identity: options.identity } : {});

    return this.required(session.id);
  };

  /**
   * Resolve a validated extension transcript already owned by a bot.
   * @param params - The transcript registration request.
   * @returns The existing owning session.
   * @throws An error if closed or the transcript is invalid or unowned.
   */
  register = (params: RegisterSession): Session => {
    this.assertOpen();

    return this.catalog.register(params);
  };

  /**
   * Stop the runtime, cancel unfinished work, and persist the stopped status.
   * @param id - The session ID.
   * @throws An error if missing, already stopping, or shutdown is not confirmed.
   */
  stop = async (id: string): Promise<void> => {
    this.required(id);
    if (this.stopping.has(id)) throw new Error('Session is stopping');

    this.stopping.add(id);

    try {
      await this.stopRuntime(id);

      for (const turn of this.repo.pendingTurns(id))
        if (unfinishedStatuses.includes(turn.status))
          this.changeTurn(
            turn.id,
            { status: 'cancelled', error: 'Session stopped' },
            unfinishedStatuses,
          );

      this.repo.update(id, { status: 'stopped' });
      this.publish(id, { type: 'resync' });
      this.changed();
    } catch (error) {
      this.interruptSession(id);
      throw error;
    } finally {
      this.stopping.delete(id);
    }
  };

  /**
   * Retain admitted work as uncertain and cancel queued work after a failed stop.
   * @param id - The session ID.
   */
  interruptSession = (id: string): void => {
    for (const turn of this.repo.pendingTurns(id)) {
      if (admittedStatuses.includes(turn.status))
        this.changeTurn(turn.id, {
          status: 'uncertain',
          error: 'Stopping runtime was not confirmed',
        });

      if (turn.status === 'queued')
        this.changeTurn(turn.id, { status: 'cancelled', error: 'Session stopped' }, ['queued']);
    }

    this.failedStopView(id, 'Stopping runtime was not confirmed');
  };

  /**
   * Persist interrupted status and publish a failed-stop error.
   * @param id - The session ID.
   * @param error - The shutdown failure description.
   */
  failedStopView = (id: string, error: string): void => {
    const runtime = this.runtimes.get(id);

    if (runtime) runtime.view = { ...runtime.view, status: 'interrupted', error };

    this.repo.update(id, { status: 'interrupted' });
    this.publish(id, { type: 'command_error', error });
    this.changed();
  };

  /**
   * Reject and remove all waiters for a turn.
   * @param id - The turn ID.
   * @param message - The rejection message.
   */
  rejectWaiters = this.notifications.rejectWaiters;

  /**
   * Reject waits for deleted turns and notify catalog listeners.
   */
  deleted = (): void => {
    for (const turnId of this.waiters.keys())
      if (!this.repo.getTurn(turnId)) this.rejectWaiters(turnId, 'Turn was deleted');

    this.changed();
  };

  /**
   * Validate and persist a source-key-deduplicated queued turn.
   * @param id - The session ID.
   * @param sourceKey - The durable deduplication key.
   * @param sourceKind - The source category.
   * @param input - The prompt and optional images.
   * @returns The inserted or matching existing turn.
   * @throws An error if closed, invalid, unavailable, or the source key conflicts.
   */
  enqueue = (id: string, sourceKey: string, sourceKind: string, input: TurnInput): Turn => {
    this.assertOpen();
    validateTurn(input, sourceKey, sourceKind);
    if (this.stopping.has(id)) throw new Error('Session is stopping');
    this.profileFor(this.required(id));

    const timestamp = this.now();

    return this.repo.enqueue({
      id: this.newTurnId(),
      session_id: id,
      source_key: sourceKey,
      source_kind: sourceKind,
      input,
      status: 'queued',
      result: null,
      response: null,
      error: null,
      started_at: null,
      inserted_at: timestamp,
      updated_at: timestamp,
    });
  };

  /**
   * Persist a turn, notify consumers, and request session dispatch.
   * @param id - The session ID.
   * @param sourceKey - The durable deduplication key.
   * @param sourceKind - The source category.
   * @param input - The prompt and optional images.
   * @returns The queued or matching existing turn.
   * @throws An error if validation or durable admission fails.
   */
  submitTurn = (id: string, sourceKey: string, sourceKind: string, input: TurnInput): Turn => {
    const turn = this.enqueue(id, sourceKey, sourceKind, input);

    this.notifyTurn(turn);
    this.dispatcher.scheduleDispatch(id);

    return turn;
  };

  /**
   * Start periodic queued-turn dispatch once while the service remains open.
   */
  startScanner = (): void => {
    if (this.started || this.closed) return;

    this.started = true;
    this.timer = setInterval(this.scan, this.dependencies.scanIntervalMs ?? 250);
    this.timer.unref();
    queueMicrotask(this.scan);
  };

  /**
   * Wait for a durable turn to leave active waiting states.
   * @param id - The turn ID.
   * @param options - The optional abort signal; aborting does not cancel execution.
   * @returns The first terminal or uncertain turn state.
   * @throws An error if the turn is missing, the wait aborts, or the service closes.
   */
  waitTurn = (id: string, options: { signal?: AbortSignal } = {}): Promise<Turn> =>
    this.notifications.waitTurn(this.requiredTurn(id), options);

  /**
   * Cancel queued work or stop the runtime before cancelling admitted work.
   * @param id - The turn ID.
   * @returns The cancelled or already finished turn.
   * @throws An error if missing, stopping, or runtime shutdown is not confirmed.
   */
  cancelTurn = async (id: string): Promise<Turn> => {
    const turn = this.requiredTurn(id);

    if (turn.status === 'queued')
      return this.changeTurn(id, { status: 'cancelled', error: 'Cancelled' }, ['queued'])!;

    if (!admittedStatuses.includes(turn.status)) return turn;

    if (this.stopping.has(turn.session_id)) throw new Error('Session is stopping');

    this.stopping.add(turn.session_id);

    try {
      await this.stopRuntime(turn.session_id);

      const cancelled = this.changeTurn(id, { status: 'cancelled', error: 'Cancelled' })!;

      this.repo.update(turn.session_id, { status: 'stopped' });
      this.publish(turn.session_id, { type: 'resync' });
      this.changed();

      return cancelled;
    } catch (error) {
      const message = 'Runtime could not be stopped; admission remains reserved';

      this.changeTurn(id, { status: 'uncertain', error: message });
      this.failedStopView(turn.session_id, message);
      throw error;
    } finally {
      this.stopping.delete(turn.session_id);
    }
  };

  /**
   * Requeue only a turn explicitly rejected by the runtime.
   * @param id - The failed turn ID.
   * @returns The requeued turn.
   * @throws An error if missing or not an explicitly rejected failed turn.
   */
  retryTurn = (id: string): Turn => {
    const turn = this.requiredTurn(id);

    if (turn.status !== 'failed' || turn.response?.success !== false)
      throw new Error('Only explicitly rejected turns may be retried');

    const retried = this.changeTurn(
      id,
      { status: 'queued', error: null, response: null, result: null, started_at: null },
      ['failed'],
    )!;

    this.dispatcher.scheduleDispatch(turn.session_id);

    return retried;
  };

  /**
   * Request dispatch for sessions with queued turns while the service is open.
   */
  scan = (): void => {
    if (this.closed) return;

    for (const id of new Set(
      this.repo
        .pendingTurns()
        .filter((turn) => turn.status === 'queued')
        .map((turn) => turn.session_id),
    ))
      this.dispatcher.scheduleDispatch(id);
  };

  /**
   * Read runtime or discovery models and retain a missing current selection.
   * @param id - The optional session ID used for runtime discovery.
   * @param current - The optional current model to retain in the result.
   * @returns The available model catalog.
   * @throws An error if closed or model discovery fails.
   */
  availableModels = async (id?: string, current?: Model | null): Promise<Array<Model>> => {
    this.assertOpen();

    const response = id
      ? await this.runtimeController.command(id, { type: 'get_available_models' })
      : null;

    if (response && !response.success)
      throw new Error(response.error ?? 'Could not load available models from Pi.');

    const models = response
      ? (response.data?.models ?? [])
      : await this.dependencies.pi.discoverModels();

    return current &&
      !models.some((model) => model.id === current.id && model.provider === current.provider)
      ? [current, ...models]
      : models;
  };

  /**
   * Read supported thinking levels from an opened session runtime.
   * @param id - The session ID.
   * @returns The supported levels, defaulting to off if omitted.
   * @throws An error if runtime discovery fails.
   */
  availableThinkingLevels = async (id: string) => {
    const response = await this.runtimeController.command(id, {
      type: 'get_available_thinking_levels',
    });

    if (!response.success)
      throw new Error(response.error ?? 'Could not load thinking levels from Pi');

    return response.data?.levels ?? ['off' as const];
  };

  /**
   * Execute a durable automation turn after checking agent ownership.
   * @param agentId - The expected owning agent ID.
   * @param sessionId - The automation session ID.
   * @param prompt - The automation prompt.
   * @param sourceKey - The optional deduplication key; defaults to a new automation UUID.
   * @returns The completed turn ID, session ID, and assistant result.
   * @throws An error for invalid ownership, unavailable agents, or noncompleted execution.
   */
  runAutomationResult = async (
    agentId: number,
    sessionId: string,
    prompt: string,
    sourceKey = `automation:${randomUUID()}`,
  ) => {
    const session = this.required(sessionId);

    if (session.agent_id !== agentId)
      throw new Error('Automation session is missing or belongs to a different agent');

    this.profileFor(session);

    const receipt = this.submitTurn(sessionId, sourceKey, 'automation', { message: prompt });
    const turn = await this.waitTurn(receipt.id);

    if (turn.status !== 'completed') throw new Error(turn.error ?? `Turn ${turn.status}`);

    return { turn_id: turn.id, session_id: turn.session_id, result: turn.result! };
  };

  private closePromise: Promise<void> | null = null;

  /**
   * Share service shutdown and permit another attempt after failed shutdown.
   * @throws An error if runtime shutdown cannot be confirmed.
   */
  close = (): Promise<void> =>
    (this.closePromise ??= this.shutdown().catch((error) => {
      this.closePromise = null;
      throw error;
    }));

  /**
   * Fence new work, stop runtimes, reject turn waits, and clear notifications.
   * @throws An error if any runtime shutdown remains unconfirmed.
   */
  shutdown = async (): Promise<void> => {
    this.closed = true;
    clearInterval(this.timer);
    await Promise.allSettled(this.openings.values());

    const results = await Promise.allSettled([...this.runtimes.keys()].map(this.stopRuntime));

    for (const id of this.waiters.keys()) this.rejectWaiters(id, 'Sessions service closed');

    this.notifications.close();
    this.catalogListeners.clear();
    this.offlineFeedback.clear();

    const failed = results.find((result) => result.status === 'rejected');

    if (failed?.status === 'rejected') throw new Error('Pi runtime shutdown was not confirmed');
  };
}
