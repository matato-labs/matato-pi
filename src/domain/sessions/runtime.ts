import { randomUUID } from 'node:crypto';

import { editorHint } from './presentation.ts';

import { addTokenUsage, tokenUsage } from './tokenUsage.ts';

import { activeStatuses, applyEvent, capEvent, commandView } from './state.ts';

import { turnOutcome, validateTurn } from './turns.ts';

import type { Runtime } from './lifecycle.ts';

import type { SessionCatalog } from './catalog.ts';

import type { SessionsService } from './service.ts';

import type {
  DialogRequest,
  DialogResponse,
  PeerContext,
  PiEvent,
  RpcCommand,
  RpcResponse,
  SessionsDependencies,
} from './types.ts';

function webCommand(cmd: RpcCommand): RpcCommand {
  const prompt = cmd.type === 'prompt' || cmd.type === 'steer' || cmd.type === 'follow_up';

  return prompt ? { ...cmd, channelContext: undefined, hostContext: { origin: 'web' } } : cmd;
}

/** Apply runtime events and commands through the shared session coordinator. */
export class SessionRuntimeController {
  /**
   * Bind runtime interaction to the session coordinator and its observers.
   * @param service - The coordinator owning session and turn state.
   * @param dependencies - The event, exit, and error observers.
   * @param catalog - The session metadata and activity updater.
   */
  constructor(
    private readonly service: SessionsService,
    private readonly dependencies: SessionsDependencies,
    private readonly catalog: SessionCatalog,
  ) {}

  /**
   * Read supported thinking levels from an opened session runtime.
   * @param id - The session ID.
   * @returns The supported levels, defaulting to off if omitted.
   * @throws An error if runtime discovery fails.
   */
  availableThinkingLevels = async (id: string) => {
    const response = await this.command(id, {
      type: 'get_available_thinking_levels',
    });

    if (!response.success)
      throw new Error(response.error ?? 'Could not load thinking levels from Pi');

    return response.data?.levels ?? ['off' as const];
  };

  /**
   * Persist and publish catalog activity for the current runtime status.
   * @param id - The session ID.
   * @param runtime - The runtime containing the current view.
   */
  status = (id: string, runtime: Runtime): void => this.catalog.status(id, runtime.view.status);

  /**
   * Apply events only from the current runtime and publish bounded display updates.
   * @param id - The session ID.
   * @param runtime - The emitting runtime.
   * @param event - The original runtime event.
   */
  onEvent = (id: string, runtime: Runtime, event: PiEvent): void => {
    if (this.service.runtimes.get(id) !== runtime || this.service.stopping.has(id)) return;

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

    const usage =
      event.type === 'message_end'
        ? addTokenUsage(
            runtime.view.token_usage ?? tokenUsage(runtime.view.messages, runtime.view.model),
            event.message,
          )
        : runtime.view.token_usage;

    runtime.view = { ...applyEvent(runtime.view, capped), token_usage: usage };
    this.trackEvent(id, runtime, capped);
    this.status(id, runtime);
    this.service.publish(id, { type: 'event', event: capped });
    this.notifyEvent(id, runtime.generation, event);
  };

  /**
   * Apply supported editor/title hints and publish the hint event.
   * @param id - The session ID.
   * @param runtime - The runtime whose view receives the hint.
   * @param event - The extension hint request.
   */
  publishHint = (id: string, runtime: Runtime, event: DialogRequest): void => {
    const hintId = `${(this.service.sequences.get(id) ?? 0) + 1}:${event.id}`;

    if (event.method === 'set_editor_text')
      runtime.view = { ...runtime.view, editor_text: editorHint(event, hintId) };

    if (event.method === 'setTitle')
      runtime.view = { ...runtime.view, title: event.title ?? event.text ?? '' };

    this.service.publish(id, { type: 'hint', event });
  };

  /**
   * Call the event observer and report observer failures.
   * @param id - The session ID.
   * @param generation - The emitting runtime generation.
   * @param event - The original runtime event.
   */
  notifyEvent = (id: string, generation: string, event: PiEvent): void => {
    try {
      this.dependencies.onEvent?.(id, generation, event);
    } catch (error) {
      if (error instanceof Error) this.service.report(error);
    }
  };

  /**
   * Track dialog deadlines, session naming, and dispatch wakeups.
   * @param id - The session ID.
   * @param runtime - The emitting runtime.
   * @param event - The bounded runtime event.
   */
  trackEvent = (id: string, runtime: Runtime, event: PiEvent): void => {
    if (event.type === 'extension_ui_request' && runtime.view.dialog === event)
      this.dialogTimer(id, runtime);

    if (event.type === 'session_info_changed' && event.name?.trim())
      this.service.updateMetadata(id, { name: event.name.trim() });

    if (event.type === 'agent_settled') {
      clearTimeout(runtime.dialogTimer);
      this.service.requestDispatch(id);
    }
  };

  /**
   * Replace the current dialog deadline and clear only the same pending dialog.
   * @param id - The session ID.
   * @param runtime - The runtime with the pending dialog.
   */
  dialogTimer = (id: string, runtime: Runtime): void => {
    clearTimeout(runtime.dialogTimer);

    const dialog = runtime.view.dialog;

    if (!dialog?.timeout || dialog.timeout <= 0) return;

    runtime.dialogTimer = setTimeout(() => {
      if (runtime.view.dialog?.id !== dialog.id) return;

      runtime.view = { ...runtime.view, dialog: null, status: 'working' };
      this.status(id, runtime);
      this.service.publish(id, { type: 'dialog_cleared' });
    }, dialog.timeout);
    runtime.dialogTimer.unref();
  };

  /**
   * Update the admitted turn from assistant output and lifecycle events.
   * @param runtime - The runtime owning the admitted turn.
   * @param event - The runtime event to apply.
   */
  applyTurnEvent = (runtime: Runtime, event: PiEvent): void => {
    const id = runtime.turnId!;

    if (event.type === 'message_end' && event.message.role === 'assistant')
      this.service.changeTurn(id, { result: event.message });

    if (event.type === 'agent_start')
      this.service.changeTurn(id, { status: 'running', started_at: this.service.now() });

    if (
      event.type === 'extension_ui_request' &&
      ['select', 'confirm', 'input', 'editor'].includes(event.method)
    )
      this.service.changeTurn(id, { status: 'waiting' });

    if (event.type === 'agent_settled') this.settleTurn(runtime);
  };

  /**
   * Settle the current turn from its assistant result and release runtime ownership.
   * @param runtime - The runtime whose turn has settled.
   */
  settleTurn = (runtime: Runtime): void => {
    const id = runtime.turnId!;
    const turn = this.service.repo.getTurn(id);

    if (turn) this.service.changeTurn(id, turnOutcome(turn));

    runtime.turnId = null;
  };

  /**
   * Mark admitted work uncertain and publish failure without replay.
   * @param id - The session ID.
   * @param runtime - The failing runtime.
   * @param error - The runtime failure description.
   */
  runtimeFailure = (id: string, runtime: Runtime, error: string): void => {
    if (this.service.runtimes.get(id) !== runtime || this.service.stopping.has(id)) return;

    if (runtime.turnId) this.service.changeTurn(runtime.turnId, { status: 'uncertain', error });

    runtime.view = {
      ...runtime.view,
      status: [...activeStatuses, 'interrupted'].includes(runtime.view.status)
        ? 'interrupted'
        : 'failed',
      error,
    };
    this.status(id, runtime);
    this.service.publish(id, { type: 'command_error', error });
  };

  /**
   * Record an active runtime exit, retain uncertain admission, and notify consumers.
   * @param id - The session ID.
   * @param runtime - The exiting runtime.
   * @param error - The exit description.
   */
  exited = (id: string, runtime: Runtime, error: string): void => {
    if (this.service.runtimes.get(id) !== runtime) return;

    clearTimeout(runtime.dialogTimer);
    if (runtime.turnId && !this.service.stopping.has(id))
      this.service.changeTurn(runtime.turnId, { status: 'uncertain', error });

    try {
      this.dependencies.onExit?.(id, runtime.generation, error);
    } catch (failure) {
      if (failure instanceof Error) this.service.report(failure);
    }

    runtime.view = {
      ...runtime.view,
      status: [...activeStatuses, 'interrupted'].includes(runtime.view.status)
        ? 'interrupted'
        : 'failed',
      error,
    };
    this.status(id, runtime);
    this.service.publish(id, { type: 'exit', error });
    this.service.runtimes.delete(id);
    this.service.streaming.release(id);
  };

  /**
   * Open the runtime, validate a command, and apply its successful response.
   * @param id - The session ID.
   * @param cmd - The RPC command to execute.
   * @returns The runtime response, including explicit rejections.
   * @throws An error if opening, validation, or request delivery fails.
   */
  command = async (id: string, cmd: RpcCommand): Promise<RpcResponse> => {
    if (cmd.type !== 'abort' && !cmd.type.startsWith('get_'))
      this.service.profileFor(this.service.required(id));

    await this.service.open(id);

    const runtime = this.service.runtimes.get(id);

    if (!runtime) throw new Error('Agent process is unavailable');

    if (cmd.type === 'abort') return this.abortWebQueue(id, runtime);

    this.validateCommand(id, runtime, cmd);

    if (cmd.type !== 'set_model' && cmd.type !== 'cycle_model')
      return this.applyCommand(id, runtime, cmd);

    // Do not admit an image turn while Pi may be changing the model.
    runtime.pendingModelChanges = (runtime.pendingModelChanges ?? 0) + 1;
    try {
      return await this.applyCommand(id, runtime, cmd);
    } finally {
      runtime.pendingModelChanges--;
      this.service.requestDispatch(id);
    }
  };

  private async applyCommand(id: string, runtime: Runtime, cmd: RpcCommand): Promise<RpcResponse> {
    const response = await runtime.process.request(webCommand(cmd));

    if (!response.success) {
      this.commandError(id, runtime, response.error ?? 'Pi rejected the command');

      return response;
    }

    runtime.view = commandView(runtime.view, cmd, response.data ?? {});
    const limits = tokenUsage([], runtime.view.model);

    runtime.view.token_usage = {
      ...(runtime.view.token_usage ?? limits),
      context_limit: limits.context_limit,
      rotation_limit: limits.rotation_limit,
    };
    if (cmd.type === 'set_session_name') this.service.updateMetadata(id, { name: cmd.name });

    if (
      ['set_model', 'set_thinking_level', 'cycle_model', 'cycle_thinking_level'].includes(cmd.type)
    )
      this.service.publish(id, { type: 'view_changed' });

    return response;
  }

  /**
   * Abort the runtime and cancel only the web prompts queued before the abort.
   * @param id - The session ID.
   * @param runtime - The runtime receiving the abort request.
   * @returns The abort response.
   * @throws An error for an existing abort barrier or uncertain request delivery.
   */
  abortWebQueue = async (id: string, runtime: Runtime): Promise<RpcResponse> => {
    if (this.service.abortBarriers.has(id)) throw new Error('Abort is already pending');

    const queued = this.service.repo
      .pendingTurns(id)
      .filter((turn) => turn.status === 'queued' && turn.source_kind === 'web');

    this.service.abortBarriers.add(id);

    try {
      const response = await runtime.process.request({ type: 'abort' });

      if (!response.success) {
        this.commandError(id, runtime, response.error ?? 'Pi rejected the command');

        return response;
      }

      queued.forEach((turn) =>
        this.service.changeTurn(
          turn.id,
          {
            status: 'cancelled',
            error: turn.input.images?.length
              ? 'Aborted; reattach images before sending again'
              : 'Aborted and restored to editor',
          },
          ['queued'],
        ),
      );
      this.service.publish(id, { type: 'view_changed' });

      return response;
    } catch (error) {
      this.commandError(
        id,
        runtime,
        error instanceof Error ? error.message : 'Abort delivery is uncertain',
      );
      throw error;
    } finally {
      this.service.abortBarriers.delete(id);
      this.service.requestDispatch(id);
    }
  };

  /**
   * Store a command failure in the view and notify subscribers.
   * @param id - The session ID.
   * @param runtime - The affected runtime.
   * @param error - The command failure description.
   */
  commandError = (id: string, runtime: Runtime, error: string): void => {
    runtime.view = { ...runtime.view, error };
    this.service.publish(id, { type: 'command_error', error });
  };

  /**
   * Validate prompt-like commands, enforce the rate limit, and record prompt activity.
   * @param id - The session ID.
   * @param runtime - The runtime holding recent prompt timestamps.
   * @param cmd - The command to validate.
   * @throws An error for invalid prompt content or more than ten prompts per second.
   */
  validateCommand = (id: string, runtime: Runtime, cmd: RpcCommand): void => {
    if (cmd.type !== 'prompt' && cmd.type !== 'follow_up' && cmd.type !== 'steer') return;

    validateTurn(
      { message: cmd.message, ...(cmd.images ? { images: cmd.images } : {}) },
      'command',
      'web',
    );

    const time = Date.now();

    runtime.promptTimes = runtime.promptTimes.filter((value) => time - value < 1000);
    if (runtime.promptTimes.length >= 10) throw new Error('Prompt rate limit exceeded');

    runtime.promptTimes.push(time);
    this.service.promptActivity(id, cmd.message);
  };

  /**
   * Answer the current dialog and resume the admitted turn.
   * @param id - The session ID.
   * @param response - The extension interaction response.
   * @throws An error if the interaction is stale or response delivery fails.
   */
  respond = async (id: string, response: DialogResponse): Promise<void> => {
    const runtime = this.service.runtimes.get(id);

    if (!runtime?.view.dialog || runtime.view.dialog.id !== response.id)
      throw new Error('This interaction is no longer pending');

    await runtime.process.respond(response);
    if (runtime.turnId) this.service.changeTurn(runtime.turnId, { status: 'running' });

    clearTimeout(runtime.dialogTimer);
    runtime.view = { ...runtime.view, dialog: null, status: 'working' };
    this.status(id, runtime);
    this.service.publish(id, { type: 'dialog_cleared' });
  };

  /**
   * Read the active runtime generation, owner, and display status.
   * @param id - The session ID.
   * @returns The active peer context.
   * @throws An error if the runtime or session metadata is unavailable.
   */
  peerContext = (id: string): PeerContext => {
    const runtime = this.service.runtimes.get(id);

    if (!runtime || this.service.stopping.has(id)) throw new Error('Peer session is not active');

    return {
      agent_id: this.service.required(id).agent_id,
      generation: runtime.generation,
      status: runtime.view.status,
    };
  };
}
