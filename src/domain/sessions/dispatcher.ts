import { editorHint } from './presentation.ts';
import { capText } from './state.ts';

import { admittedStatuses, imageModelError } from './turns.ts';

import type { Runtime } from './lifecycle.ts';

import type { SessionsService } from './service.ts';

import type { DialogRequest, RpcResponse, Turn } from './types.ts';

function rejectedEditorEvent(turn: Turn, text = turn.input.message): DialogRequest {
  return {
    type: 'extension_ui_request',
    id: turn.id,
    method: 'set_editor_text',
    text,
    ...(turn.input.images?.length && { hasImages: true }),
  };
}

function webRejection(turn: Turn, error: string): string {
  return turn.input.images?.length
    ? `${error} Reattach the images before retrying if they are no longer attached.`
    : error;
}

/** Serialize queued-turn admission and prompt delivery for each session. */
export class SessionTurnDispatcher {
  /**
   * Bind dispatch to the session coordinator.
   * @param service - The coordinator holding durable turns, runtimes, and lifecycle barriers.
   * @param started - Whether the coordinator has started scanning for queued work.
   */
  constructor(
    private readonly service: SessionsService,
    private readonly started: () => boolean,
  ) {}

  /**
   * Coalesce dispatch requests and serialize dispatch work for a session.
   * @param id - The session ID.
   */
  scheduleDispatch = (id: string): void => {
    if (
      !this.started() ||
      this.service.closed ||
      this.service.stopping.has(id) ||
      this.service.abortBarriers.has(id)
    )
      return;

    if (this.service.dispatches.has(id)) {
      this.service.dispatchRequested.add(id);

      return;
    }

    const pending = Promise.resolve()
      .then(() => this.dispatch(id))
      .catch((error: Error) => this.service.report(error))
      .finally(() => {
        this.service.dispatches.delete(id);
        if (this.service.dispatchRequested.delete(id)) this.scheduleDispatch(id);
      });

    this.service.dispatches.set(id, pending);
  };

  /**
   * Open a runtime and admit the next turn unless stopping or aborted.
   * @param id - The session ID.
   */
  dispatch = async (id: string): Promise<void> => {
    if (this.dispatchBlocked(id)) return;

    const next = this.nextTurn(id);

    if (!next) return;

    try {
      await this.service.open(id);
      if (this.dispatchBlocked(id)) return;

      await this.service.prepareTurn(id, next.input);
      this.service.profileFor(this.service.required(id));
    } catch (error) {
      this.admissionFailed(next, error instanceof Error ? error.message : 'Pi failed to start');

      return;
    }

    if (this.dispatchBlocked(id)) return;

    this.admit(next);
  };

  /**
   * Check lifecycle barriers that prevent turn dispatch.
   * @param id - The session ID.
   * @returns Whether closed, stopping, or awaiting abort.
   */
  dispatchBlocked = (id: string): boolean =>
    this.service.closed || this.service.stopping.has(id) || this.service.abortBarriers.has(id);

  /**
   * Fail a queued turn and restore rejected web prompt text to the editor.
   * @param turn - The queued turn that could not start.
   * @param error - The admission failure description.
   */
  admissionFailed = (turn: Turn, error: string): void => {
    if (this.dispatchBlocked(turn.session_id)) return;

    const failed = this.service.changeTurn(turn.id, { status: 'failed', error }, ['queued']);

    if (failed?.status !== 'failed' || turn.source_kind !== 'web') return;

    const runtime = this.service.runtimes.get(turn.session_id);

    if (runtime) {
      this.rejectedPrompt(runtime, turn, error);

      return;
    }

    const feedback = webRejection(turn, error);
    this.service.publish(turn.session_id, { type: 'command_error', error: feedback });

    const hintId = `${(this.service.sequences.get(turn.session_id) ?? 0) + 1}:${turn.id}`;

    const event = rejectedEditorEvent(turn, capText(turn.input.message));
    this.service.offlineFeedback.set(turn.session_id, {
      error: feedback,
      editor_text: editorHint(event, hintId),
    });
    this.service.publish(turn.session_id, { type: 'hint', event });
  };

  /**
   * Read the next queued turn only when no admitted turn reserves the session.
   * @param id - The session ID.
   * @returns The next queued turn, or undefined if blocked or empty.
   */
  nextTurn = (id: string): Turn | undefined => {
    const turns = this.service.repo.pendingTurns(id);

    if (turns.some((turn) => admittedStatuses.includes(turn.status))) return;

    return turns.find((turn) => turn.status === 'queued');
  };

  /**
   * Claim a queued turn for an idle runtime and begin prompt delivery.
   * @param next - The queued turn to admit.
   */
  admit = (next: Turn): void => {
    const runtime = this.service.runtimes.get(next.session_id);

    if (!runtime || runtime.turnId || !['settled', 'interrupted'].includes(runtime.view.status))
      return;

    if (next.input.images?.length && runtime.pendingModelChanges) return;

    const modelError = imageModelError(next.input, runtime.view.model);

    if (modelError) {
      this.admissionFailed(next, modelError);
      this.scheduleDispatch(next.session_id);
      return;
    }

    const claimed = this.service.repo.claim(next.id);

    if (!claimed) return;

    runtime.turnId = claimed.id;
    this.service.notifyTurn(claimed);
    this.service.promptActivity(next.session_id, claimed.input.message);
    void this.dispatchPrompt(runtime, claimed);
  };

  /**
   * Deliver an admitted prompt and retain uncertainty if delivery fails.
   * @param runtime - The runtime reserved for the turn.
   * @param turn - The admitted durable turn.
   */
  dispatchPrompt = async (runtime: Runtime, turn: Turn): Promise<void> => {
    try {
      const response = await runtime.process.request({
        message: turn.input.message,
        images: turn.input.images?.map((image) => ({ ...image, type: 'image' })),
        hostContext: {
          origin: turn.source_kind,
          ...(turn.source_kind === 'channel' && turn.input.channelContext
            ? { channel: turn.input.channelContext }
            : {}),
        },
        type: 'prompt',
      });

      if (!this.service.stopping.has(turn.session_id)) this.turnResponse(runtime, turn, response);
    } catch (error) {
      if (!this.service.stopping.has(turn.session_id))
        this.service.changeTurn(turn.id, {
          status: 'uncertain',
          error: error instanceof Error ? error.message : 'Pi delivery is uncertain',
        });
    }
  };

  /**
   * Record prompt acknowledgement or failure and release rejected admission.
   * @param runtime - The runtime receiving the response.
   * @param turn - The admitted turn.
   * @param response - The prompt RPC response.
   */
  turnResponse = (runtime: Runtime, turn: Turn, response: RpcResponse): void => {
    if (response.success && response.data?.disposition !== 'handled') {
      this.service.changeTurn(turn.id, { response });
      this.service.changeTurn(turn.id, { status: 'waiting' }, ['dispatching']);

      return;
    }

    const error = response.success
      ? 'Prompt was handled without executing an agent turn'
      : (response.error ?? 'Pi rejected the command');

    this.service.changeTurn(turn.id, { status: 'failed', response, error });
    if (runtime.turnId === turn.id) runtime.turnId = null;

    if (!response.success) this.rejectedPrompt(runtime, turn, error);

    this.scheduleDispatch(turn.session_id);
  };

  /**
   * Publish a prompt error and restore rejected web input as an editor hint.
   * @param runtime - The affected runtime.
   * @param turn - The rejected turn.
   * @param error - The rejection description.
   */
  rejectedPrompt = (runtime: Runtime, turn: Turn, error: string): void => {
    const web = turn.source_kind === 'web';
    const feedback = web ? webRejection(turn, error) : error;
    runtime.view = { ...runtime.view, error: feedback };
    this.service.publish(turn.session_id, { type: 'command_error', error: feedback });
    if (web)
      this.service.runtimeController.publishHint(
        turn.session_id,
        runtime,
        rejectedEditorEvent(turn),
      );
  };
}
