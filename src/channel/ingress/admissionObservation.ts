import { ChannelError } from '../types.ts';

import type { ChannelEvent } from '../eventTypes.ts';

import type { ChannelTurn } from '../types.ts';

import { channelResultText } from './admissionResult.ts';

import type { AdmissionDependencies } from './admissionProtocol.ts';

export interface AdmissionObservationContext {
  /**
   * Revalidates an active running or uncertain event after asynchronous work.
   * @returns Current authorized event.
   * @throws {ChannelError} If interrupted or stale.
   */
  current(): Promise<ChannelEvent>;

  /**
   * Reads the active event and checks its pinned route synchronously.
   * @returns Current event.
   * @throws {ChannelError} If interrupted or stale.
   */
  live(): ChannelEvent;

  /**
   * Reconciles an uncertain admission through its durable source key.
   * @returns Resolves after linking a known turn or recording uncertainty.
   */
  reconcile(): Promise<void>;

  /**
   * Checks whether this observation still owns its job.
   * @returns Whether the job has not been interrupted.
   */
  active(): boolean;
}

export class AdmissionObservation {
  /**
   * Creates turn observation using admission's durable services.
   * @param dependencies - Repository, session lookup, reactions and reply enqueue services.
   */
  constructor(private readonly dependencies: AdmissionDependencies) {}

  private async reactions(
    context: AdmissionObservationContext,
    event: ChannelEvent,
    turn: ChannelTurn,
  ) {
    if (!turn.started_at) return;

    event = context.live();
    await this.dependencies.reaction(event, 'start');
    await context.current();
    event = context.live();
    if (turn.status === 'completed') await this.dependencies.reaction(event, 'success');
    else if (turn.status === 'failed' || turn.status === 'cancelled')
      await this.dependencies.reaction(event, 'failure');
  }

  private async complete(
    context: AdmissionObservationContext,
    event: ChannelEvent,
    turn: ChannelTurn,
  ) {
    const repo = this.dependencies.repository;

    try {
      const text = channelResultText(turn.result);

      await this.dependencies.enqueue(
        { key: `turn:${turn.id}`, purpose: 'reply', expected_binding_epoch: event.binding_epoch! },
        event.binding_id!,
        text,
      );
      await context.current();

      const current = context.live();

      repo.updateEvent(current.id, { state: 'completed', error: null });
    } catch (error) {
      const current = repo.getEvent(event.id);

      if (!context.active() || !current || !['running', 'uncertain'].includes(current.state))
        return;

      repo.updateEvent(event.id, {
        state: 'failed',
        error: error instanceof ChannelError ? error.code : 'reply_enqueue_failed',
      });
    }
  }

  /**
   * Observes one accepted turn and persists reactions, replies and terminal state.
   * @param context - Active job authority checks and uncertain-admission reconciliation.
   * @returns Resolves after this observation pass.
   * @throws {Error} If session lookup, route checks, reactions or persistence fail.
   */
  async observe(context: AdmissionObservationContext) {
    let event = await context.current();

    if (!event.turn_id) {
      await context.reconcile();

      return;
    }

    const turn = await this.dependencies.sessions.getTurn(event.turn_id);

    event = await context.current();
    if (!turn) return;

    await this.reactions(context, event, turn);
    await context.current();
    event = context.live();

    if (turn.status === 'completed') {
      await this.complete(context, event, turn);

      return;
    }

    if (['failed', 'cancelled', 'uncertain'].includes(turn.status)) {
      this.dependencies.repository.updateEvent(event.id, {
        state: turn.status,
        error: turn.error ?? null,
      });
    }
  }
}
