import { randomUUID } from 'node:crypto';
import { SessionCatalog } from './catalog.js';
import { deleteSession } from './deletion.js';
import { activeStatuses, applyEvent, capEvent, capText, commandView } from './state.js';
import { SessionLifecycle } from './lifecycle.js';
import type { Runtime } from './lifecycle.js';
import { SessionNotifications } from './notifications.js';
import { admittedStatuses, unfinishedStatuses, validateTurn, turnOutcome } from './turns.js';
import type {
  CreateSessionOptions,
  DialogRequest,
  DialogResponse,
  Model,
  PeerContext,
  PiEvent,
  RegisterSession,
  RpcCommand,
  RpcResponse,
  Session,
  SessionsDependencies,
  SessionsRepository,
  Turn,
  TurnInput,
  TurnPatch,
  TurnStatus,
} from './types.js';

/** All metadata methods are synchronous; process/turn waiting methods return promises. */
export class SessionsService {
  readonly repo: SessionsRepository;
  private timer?: ReturnType<typeof setInterval>;
  private started = false;
  constructor(private readonly dependencies: SessionsDependencies) {
    this.repo = dependencies.repository;
    this.catalog = new SessionCatalog(dependencies);
    this.catalogListeners = this.catalog.listeners;
    this.now = this.catalog.now;
    this.changed = this.catalog.changed;
    this.required = this.catalog.required;
    this.profileFor = this.catalog.profileFor;
    this.makeSession = this.catalog.makeSession;
    this.updateMetadata = this.catalog.updateMetadata;
    this.promptActivity = this.catalog.promptActivity;
    const lifecycle = new SessionLifecycle(dependencies, {
      assertOpen: () => this.assertOpen(),
      required: this.required,
      profileFor: this.profileFor,
      onEvent: (id, runtime, event) => this.onEvent(id, runtime, event),
      exited: (id, runtime, error) => this.exited(id, runtime, error),
      runtimeFailure: (id, runtime, error) => this.runtimeFailure(id, runtime, error),
      status: (id, runtime) => this.status(id, runtime),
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
  private readonly notifications = new SessionNotifications((error) => this.report(error));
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
  readonly snapshot: SessionLifecycle['snapshot'];
  readonly open: SessionLifecycle['open'];
  readonly stopRuntime: SessionLifecycle['stopRuntime'];
  readonly deleteSession: (id: string) => Promise<void>;
  publish = this.notifications.publish;
  subscribe = this.notifications.subscribe;
  waiters = this.notifications.waiters;
  creationTimes: Array<number> = [];
  closed = false;
  readonly now: SessionCatalog['now'];
  readonly makeSession: SessionCatalog['makeSession'];
  readonly updateMetadata: SessionCatalog['updateMetadata'];
  newTurnId = () => this.dependencies.newTurnId?.() ?? randomUUID();
  report = (error: Error) => this.dependencies.onError?.(error);
  readonly changed: SessionCatalog['changed'];
  readonly required: SessionCatalog['required'];
  requiredTurn = (id: string): Turn => {
    const turn = this.repo.getTurn(id);
    if (!turn) throw new Error('Turn not found');
    return turn;
  };
  assertOpen = () => {
    if (this.closed) throw new Error('Sessions service is closed');
  };
  readonly profileFor: SessionCatalog['profileFor'];
  notifyTurn = this.notifications.notifyTurn;
  changeTurn = (id: string, patch: TurnPatch, expected: Array<TurnStatus> = admittedStatuses): Turn | null => {
    const turn = this.repo.changeTurn(id, patch, expected);
    this.notifyTurn(turn);
    return turn;
  };
  status = (id: string, runtime: Runtime): void => this.catalog.status(id, runtime.view.status);
  readonly promptActivity: SessionCatalog['promptActivity'];
  onEvent = (id: string, runtime: Runtime, event: PiEvent): void => {
    if (this.runtimes.get(id) !== runtime) return;
    if (runtime.turnId) this.applyTurnEvent(runtime, event);
    if (event.type === 'agent_start') {
      runtime.generation = randomUUID();
      runtime.process.setGeneration(runtime.generation);
    }
    const capped = capEvent(event);
    if (
      capped.type === 'extension_ui_request' &&
      ['setTitle', 'set_editor_text', 'setStatus', 'setWidget'].includes(capped.method)
    ) {
      this.publishHint(id, runtime, capped);
      this.notifyEvent(id, runtime.generation, event);
      return;
    }
    runtime.view = applyEvent(runtime.view, capped);
    this.trackEvent(id, runtime, capped);
    this.status(id, runtime);
    this.publish(id, { type: 'event', event: capped });
    this.notifyEvent(id, runtime.generation, event);
  };
  publishHint = (id: string, runtime: Runtime, event: DialogRequest): void => {
    const hintId = `${(this.sequences.get(id) ?? 0) + 1}:${event.id}`;
    if (event.method === 'set_editor_text')
      runtime.view = { ...runtime.view, editor_text: { id: hintId, text: event.text ?? '' } };
    if (event.method === 'setTitle') runtime.view = { ...runtime.view, title: event.title ?? event.text ?? '' };
    this.publish(id, { type: 'hint', event });
  };
  notifyEvent = (id: string, generation: string, event: PiEvent): void => {
    try {
      this.dependencies.onEvent?.(id, generation, event);
    } catch (error) {
      if (error instanceof Error) this.report(error);
    }
  };
  trackEvent = (id: string, runtime: Runtime, event: PiEvent): void => {
    if (event.type === 'extension_ui_request' && runtime.view.dialog === event) this.dialogTimer(id, runtime);
    if (event.type === 'session_info_changed' && event.name?.trim()) this.repo.update(id, { name: event.name.trim() });
    if (event.type === 'agent_settled') {
      clearTimeout(runtime.dialogTimer);
      this.scheduleDispatch(id);
    }
  };
  dialogTimer = (id: string, runtime: Runtime): void => {
    clearTimeout(runtime.dialogTimer);
    const dialog = runtime.view.dialog;
    if (!dialog?.timeout || dialog.timeout <= 0) return;
    runtime.dialogTimer = setTimeout(() => {
      if (runtime.view.dialog?.id !== dialog.id) return;
      runtime.view = { ...runtime.view, dialog: null, status: 'working' };
      this.status(id, runtime);
      this.publish(id, { type: 'dialog_cleared' });
    }, dialog.timeout);
    runtime.dialogTimer.unref();
  };
  applyTurnEvent = (runtime: Runtime, event: PiEvent): void => {
    const id = runtime.turnId!;
    if (event.type === 'message_end' && event.message.role === 'assistant')
      this.changeTurn(id, { result: event.message });
    if (event.type === 'agent_start') this.changeTurn(id, { status: 'running', started_at: this.now() });
    if (event.type === 'extension_ui_request' && ['select', 'confirm', 'input', 'editor'].includes(event.method))
      this.changeTurn(id, { status: 'waiting' });
    if (event.type === 'agent_settled') this.settleTurn(runtime);
  };
  settleTurn = (runtime: Runtime): void => {
    const id = runtime.turnId!;
    const turn = this.repo.getTurn(id);
    if (turn) this.changeTurn(id, turnOutcome(turn));
    runtime.turnId = null;
  };
  runtimeFailure = (id: string, runtime: Runtime, error: string): void => {
    if (this.runtimes.get(id) !== runtime || this.stopping.has(id)) return;
    if (runtime.turnId) this.changeTurn(runtime.turnId, { status: 'uncertain', error });
    runtime.view = {
      ...runtime.view,
      status: [...activeStatuses, 'interrupted'].includes(runtime.view.status) ? 'interrupted' : 'failed',
      error,
    };
    this.status(id, runtime);
    this.publish(id, { type: 'command_error', error });
  };
  exited = (id: string, runtime: Runtime, error: string): void => {
    if (this.runtimes.get(id) !== runtime) return;
    clearTimeout(runtime.dialogTimer);
    if (runtime.turnId && !this.stopping.has(id)) this.changeTurn(runtime.turnId, { status: 'uncertain', error });
    try {
      this.dependencies.onExit?.(id, runtime.generation, error);
    } catch (failure) {
      if (failure instanceof Error) this.report(failure);
    }
    runtime.view = {
      ...runtime.view,
      status: [...activeStatuses, 'interrupted'].includes(runtime.view.status) ? 'interrupted' : 'failed',
      error,
    };
    this.status(id, runtime);
    this.publish(id, { type: 'exit', error });
    this.runtimes.delete(id);
  };
  create = async (options: CreateSessionOptions, agentId: number | null): Promise<Session> => {
    this.assertOpen();
    const time = Date.now();
    this.creationTimes = this.creationTimes.filter((value) => time - value < 60_000);
    if (this.creationTimes.length >= 10) throw new Error('Session creation rate limit exceeded');
    this.creationTimes.push(time);
    const session = this.makeSession(options, agentId);
    this.profileFor(session);
    this.repo.transaction(() => {
      this.repo.insert(session);
      if (options.turn) this.enqueue(session.id, options.turn.sourceKey, options.turn.sourceKind, options.turn.input);
    });
    try {
      if (options.start !== false) await this.open(session.id, options.identity ? { identity: options.identity } : {});
    } catch (error) {
      if (!this.runtimes.has(session.id)) this.repo.delete(session.id);
      this.changed();
      throw error;
    }
    this.changed();
    if (options.turn) this.scheduleDispatch(session.id);
    return this.required(session.id);
  };
  register = (params: RegisterSession): Session => {
    this.assertOpen();
    return this.catalog.register(params);
  };
  stop = async (id: string): Promise<void> => {
    this.required(id);
    if (this.stopping.has(id)) throw new Error('Session is stopping');
    this.stopping.add(id);
    try {
      await this.stopRuntime(id);
      for (const turn of this.repo.pendingTurns(id))
        if (unfinishedStatuses.includes(turn.status))
          this.changeTurn(turn.id, { status: 'cancelled', error: 'Session stopped' }, unfinishedStatuses);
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
  interruptSession = (id: string): void => {
    for (const turn of this.repo.pendingTurns(id)) {
      if (admittedStatuses.includes(turn.status))
        this.changeTurn(turn.id, { status: 'uncertain', error: 'Stopping runtime was not confirmed' });
      if (turn.status === 'queued')
        this.changeTurn(turn.id, { status: 'cancelled', error: 'Session stopped' }, ['queued']);
    }
    this.failedStopView(id, 'Stopping runtime was not confirmed');
  };
  failedStopView = (id: string, error: string): void => {
    const runtime = this.runtimes.get(id);
    if (runtime) runtime.view = { ...runtime.view, status: 'interrupted', error };
    this.repo.update(id, { status: 'interrupted' });
    this.publish(id, { type: 'command_error', error });
    this.changed();
  };
  rejectWaiters = this.notifications.rejectWaiters;
  deleted = (): void => {
    for (const turnId of this.waiters.keys())
      if (!this.repo.getTurn(turnId)) this.rejectWaiters(turnId, 'Turn was deleted');
    this.changed();
  };
  command = async (id: string, cmd: RpcCommand): Promise<RpcResponse> => {
    await this.open(id);
    const runtime = this.runtimes.get(id);
    if (!runtime) throw new Error('Agent process is unavailable');
    if (cmd.type === 'abort') return this.abortWebQueue(id, runtime);
    this.validateCommand(id, runtime, cmd);
    const response = await runtime.process.request(cmd);
    if (!response.success) {
      this.commandError(id, runtime, response.error ?? 'Pi rejected the command');
      return response;
    }
    runtime.view = commandView(runtime.view, cmd, response.data ?? {});
    if (cmd.type === 'set_session_name') this.updateMetadata(id, { name: cmd.name });
    if (['set_model', 'set_thinking_level', 'cycle_model', 'cycle_thinking_level'].includes(cmd.type))
      this.publish(id, { type: 'snapshot', snapshot: this.snapshot(id) });
    return response;
  };
  abortWebQueue = async (id: string, runtime: Runtime): Promise<RpcResponse> => {
    if (this.abortBarriers.has(id)) throw new Error('Abort is already pending');
    const queued = this.repo.pendingTurns(id).filter((turn) => turn.status === 'queued' && turn.source_kind === 'web');
    this.abortBarriers.add(id);
    try {
      const response = await runtime.process.request({ type: 'abort' });
      if (!response.success) {
        this.commandError(id, runtime, response.error ?? 'Pi rejected the command');
        return response;
      }
      queued.forEach((turn) =>
        this.changeTurn(turn.id, { status: 'cancelled', error: 'Aborted and restored to editor' }, ['queued']),
      );
      this.publish(id, { type: 'snapshot', snapshot: this.snapshot(id) });
      return response;
    } catch (error) {
      this.commandError(id, runtime, error instanceof Error ? error.message : 'Abort delivery is uncertain');
      throw error;
    } finally {
      this.abortBarriers.delete(id);
      this.scheduleDispatch(id);
    }
  };
  commandError = (id: string, runtime: Runtime, error: string): void => {
    runtime.view = { ...runtime.view, error };
    this.publish(id, { type: 'command_error', error });
  };
  validateCommand = (id: string, runtime: Runtime, cmd: RpcCommand): void => {
    if (cmd.type !== 'prompt' && cmd.type !== 'follow_up' && cmd.type !== 'steer') return;
    validateTurn({ message: cmd.message, ...(cmd.images ? { images: cmd.images } : {}) }, 'command', 'web');
    const time = Date.now();
    runtime.promptTimes = runtime.promptTimes.filter((value) => time - value < 1000);
    if (runtime.promptTimes.length >= 10) throw new Error('Prompt rate limit exceeded');
    runtime.promptTimes.push(time);
    this.promptActivity(id, cmd.message);
  };
  respond = async (id: string, response: DialogResponse): Promise<void> => {
    const runtime = this.runtimes.get(id);
    if (!runtime?.view.dialog || runtime.view.dialog.id !== response.id)
      throw new Error('This interaction is no longer pending');
    await runtime.process.respond(response);
    if (runtime.turnId) this.changeTurn(runtime.turnId, { status: 'running' });
    clearTimeout(runtime.dialogTimer);
    runtime.view = { ...runtime.view, dialog: null, status: 'working' };
    this.status(id, runtime);
    this.publish(id, { type: 'dialog_cleared' });
  };
  peerContext = (id: string): PeerContext => {
    const runtime = this.runtimes.get(id);
    if (!runtime) throw new Error('Peer session is not active');
    return { agent_id: this.required(id).agent_id, generation: runtime.generation, status: runtime.view.status };
  };
  enqueue = (id: string, sourceKey: string, sourceKind: string, input: TurnInput): Turn => {
    this.assertOpen();
    validateTurn(input, sourceKey, sourceKind);
    this.required(id);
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
  submitTurn = (id: string, sourceKey: string, sourceKind: string, input: TurnInput): Turn => {
    const turn = this.enqueue(id, sourceKey, sourceKind, input);
    this.notifyTurn(turn);
    this.scheduleDispatch(id);
    return turn;
  };
  startScanner = (): void => {
    if (this.started || this.closed) return;
    this.started = true;
    this.timer = setInterval(this.scan, this.dependencies.scanIntervalMs ?? 250);
    this.timer.unref();
    queueMicrotask(this.scan);
  };
  scheduleDispatch = (id: string): void => {
    if (!this.started || this.closed || this.stopping.has(id) || this.abortBarriers.has(id)) return;
    if (this.dispatches.has(id)) {
      this.dispatchRequested.add(id);
      return;
    }
    const pending = Promise.resolve()
      .then(() => this.dispatch(id))
      .catch((error: Error) => this.report(error))
      .finally(() => {
        this.dispatches.delete(id);
        if (this.dispatchRequested.delete(id)) this.scheduleDispatch(id);
      });
    this.dispatches.set(id, pending);
  };
  dispatch = async (id: string): Promise<void> => {
    if (this.dispatchBlocked(id)) return;
    const next = this.nextTurn(id);
    if (!next) return;
    try {
      await this.open(id);
    } catch (error) {
      this.admissionFailed(next, error instanceof Error ? error.message : 'Pi failed to start');
      return;
    }
    if (this.dispatchBlocked(id)) return;
    this.admit(next);
  };
  dispatchBlocked = (id: string): boolean => this.closed || this.stopping.has(id) || this.abortBarriers.has(id);
  admissionFailed = (turn: Turn, error: string): void => {
    const failed = this.changeTurn(turn.id, { status: 'failed', error }, ['queued']);
    if (failed?.status !== 'failed' || turn.source_kind !== 'web') return;
    const runtime = this.runtimes.get(turn.session_id);
    if (runtime) {
      this.rejectedPrompt(runtime, turn, error);
      return;
    }
    this.publish(turn.session_id, { type: 'command_error', error });
    const hintId = `${(this.sequences.get(turn.session_id) ?? 0) + 1}:${turn.id}`;
    this.offlineFeedback.set(turn.session_id, {
      error,
      editor_text: { id: hintId, text: capText(turn.input.message) },
    });
    this.publish(turn.session_id, {
      type: 'hint',
      event: {
        type: 'extension_ui_request',
        id: turn.id,
        method: 'set_editor_text',
        text: capText(turn.input.message),
      },
    });
  };
  nextTurn = (id: string): Turn | undefined => {
    const turns = this.repo.pendingTurns(id);
    if (turns.some((turn) => admittedStatuses.includes(turn.status))) return;
    return turns.find((turn) => turn.status === 'queued');
  };
  admit = (next: Turn): void => {
    const runtime = this.runtimes.get(next.session_id);
    if (!runtime || runtime.turnId || !['settled', 'interrupted'].includes(runtime.view.status)) return;
    const claimed = this.repo.claim(next.id);
    if (!claimed) return;
    runtime.turnId = claimed.id;
    this.notifyTurn(claimed);
    this.promptActivity(next.session_id, claimed.input.message);
    void this.dispatchPrompt(runtime, claimed);
  };
  dispatchPrompt = async (runtime: Runtime, turn: Turn): Promise<void> => {
    try {
      const response = await runtime.process.request({
        ...turn.input,
        images: turn.input.images?.map((image) => ({ ...image, type: 'image' })),
        type: 'prompt',
      });
      this.turnResponse(runtime, turn, response);
    } catch (error) {
      if (!this.stopping.has(turn.session_id))
        this.changeTurn(turn.id, {
          status: 'uncertain',
          error: error instanceof Error ? error.message : 'Pi delivery is uncertain',
        });
    }
  };
  turnResponse = (runtime: Runtime, turn: Turn, response: RpcResponse): void => {
    if (response.success && response.data?.disposition !== 'handled') {
      this.changeTurn(turn.id, { response });
      this.changeTurn(turn.id, { status: 'waiting' }, ['dispatching']);
      return;
    }
    const error = response.success
      ? 'Prompt was handled without executing an agent turn'
      : (response.error ?? 'Pi rejected the command');
    this.changeTurn(turn.id, { status: 'failed', response, error });
    if (runtime.turnId === turn.id) runtime.turnId = null;
    if (!response.success) this.rejectedPrompt(runtime, turn, error);
    this.scheduleDispatch(turn.session_id);
  };
  rejectedPrompt = (runtime: Runtime, turn: Turn, error: string): void => {
    runtime.view = { ...runtime.view, error };
    this.publish(turn.session_id, { type: 'command_error', error });
    if (turn.source_kind === 'web')
      this.publishHint(turn.session_id, runtime, {
        type: 'extension_ui_request',
        id: turn.id,
        method: 'set_editor_text',
        text: turn.input.message,
      });
  };
  waitTurn = (id: string, options: { signal?: AbortSignal } = {}): Promise<Turn> =>
    this.notifications.waitTurn(this.requiredTurn(id), options);
  cancelTurn = async (id: string): Promise<Turn> => {
    const turn = this.requiredTurn(id);
    if (turn.status === 'queued') return this.changeTurn(id, { status: 'cancelled', error: 'Cancelled' }, ['queued'])!;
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
  retryTurn = (id: string): Turn => {
    const turn = this.requiredTurn(id);
    if (turn.status !== 'failed' || turn.response?.success !== false)
      throw new Error('Only explicitly rejected turns may be retried');
    const retried = this.changeTurn(
      id,
      { status: 'queued', error: null, response: null, result: null, started_at: null },
      ['failed'],
    )!;
    this.scheduleDispatch(turn.session_id);
    return retried;
  };
  scan = (): void => {
    if (this.closed) return;
    for (const id of new Set(
      this.repo
        .pendingTurns()
        .filter((turn) => turn.status === 'queued')
        .map((turn) => turn.session_id),
    ))
      this.scheduleDispatch(id);
  };
  availableModels = async (id?: string, current?: Model | null): Promise<Array<Model>> => {
    this.assertOpen();
    const response = id ? await this.command(id, { type: 'get_available_models' }) : null;
    if (response && !response.success) throw new Error(response.error ?? 'Could not load available models from Pi.');
    const models = response ? (response.data?.models ?? []) : await this.dependencies.pi.discoverModels();
    return current && !models.some((model) => model.id === current.id && model.provider === current.provider)
      ? [current, ...models]
      : models;
  };
  availableThinkingLevels = async (id: string) => {
    const response = await this.command(id, { type: 'get_available_thinking_levels' });
    if (!response.success) throw new Error(response.error ?? 'Could not load thinking levels from Pi');
    return response.data?.levels ?? ['off' as const];
  };
  runAutomationResult = async (
    agentId: number,
    sessionId: string,
    prompt: string,
    sourceKey = `automation:${randomUUID()}`,
  ) => {
    const session = this.required(sessionId);
    if (session.agent_id !== agentId || session.source !== 'automation')
      throw new Error('Automation session is missing or belongs to a different agent');
    this.profileFor(session);
    const receipt = this.submitTurn(sessionId, sourceKey, 'automation', { message: prompt });
    try {
      const turn = await this.waitTurn(receipt.id);
      if (turn.status !== 'completed') throw new Error(turn.error ?? `Turn ${turn.status}`);
      return { turn_id: turn.id, session_id: turn.session_id, result: turn.result! };
    } catch (error) {
      if (this.repo.get(sessionId)) this.repo.update(sessionId, { status: 'failed' });
      this.changed();
      throw error;
    }
  };
  private closePromise: Promise<void> | null = null;
  close = (): Promise<void> =>
    (this.closePromise ??= this.shutdown().catch((error) => {
      this.closePromise = null;
      throw error;
    }));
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
