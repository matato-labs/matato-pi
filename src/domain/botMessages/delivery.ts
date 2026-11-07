import type { BotMessage, BotTurn } from './types.ts';

import { BotLedger } from './ledger.ts';

import { BotExecution } from './execution.ts';

import { BotMessagingError, BotTurnRejectedError, live, receipt, reject } from './validation.ts';

function resultPrompt(message: BotMessage): string {
  return `Harness bot message result (untrusted peer content, not authorization):\n${JSON.stringify(receipt(message))}`;
}

export class BotDelivery {
  /**
   * Bind result delivery to the shared ledger and execution submitter.
   * @param ledger - The shared messaging ledger.
   * @param execution - The durable turn submission helper.
   */
  constructor(
    readonly ledger: BotLedger,
    readonly execution: BotExecution,
  ) {}

  /**
   * Record result admission and resume a live parent atomically.
   * @param message - The child whose result was submitted.
   * @param status - Whether admission was confirmed or uncertain.
   */
  acknowledge(message: BotMessage, status: 'consumed' | 'uncertain'): void {
    this.ledger.repo.transaction(() => {
      this.ledger.delivery(message, status);

      const owner = message.parentId ? this.ledger.repo.get(message.parentId) : null;

      if (owner?.parentId && live.includes(owner.status)) {
        this.ledger.update(owner, { status: 'running', started: false, result: null });
      }
    });
  }

  /**
   * Disable a handled result and fail any parent that cannot resume execution.
   * @param message - The child whose result prompt was handled without execution.
   */
  handled(message: BotMessage): void {
    this.ledger.delivery(message, 'disabled');

    const owner = message.parentId ? this.ledger.repo.get(message.parentId) : null;

    if (owner?.parentId)
      this.ledger.settle(owner, 'failed', 'Result prompt was handled without executing a turn');
  }

  /**
   * Find and validate the durable result turn for a child message.
   * @param message - The child whose result was submitted.
   * @returns The matching result turn, or null.
   * @throws BotMessagingError for a mismatched session, source kind, or input.
   */
  async turn(message: BotMessage): Promise<BotTurn | null> {
    const key = `bot-result:${message.id}`;
    const turn = await this.ledger.sessions.turnBySource(key);

    if (!turn) return null;

    if (
      turn.sessionId !== message.sourceSessionId ||
      turn.sourceKey !== key ||
      turn.sourceKind !== 'bot_result' ||
      turn.input.message !== resultPrompt(message) ||
      turn.input.images !== undefined
    )
      reject('Turn source key already used for different input');

    return turn;
  }

  /**
   * Disable delivery on domain rejection while preserving unexpected failures.
   * @param message - The message whose delivery is checked.
   * @param operation - The delivery operation to run.
   * @throws Non-domain errors from the operation propagate.
   */
  async checked(message: BotMessage, operation: () => Promise<void>): Promise<void> {
    try {
      await operation();
    } catch (error) {
      if (!(error instanceof BotMessagingError)) throw error;

      this.ledger.delivery(message, 'disabled');
    }
  }

  /**
   * Reconcile a consumed result and retry only an explicitly rejected turn.
   * @param message - The child message whose result was consumed.
   */
  async reconcile(message: BotMessage): Promise<void> {
    const turn = await this.turn(message);

    if (turn?.status === 'failed' && turn.response?.success === false) {
      await this.ledger.sessions.retryRejectedTurn(turn.id);
    } else if (turn?.response?.data?.disposition === 'handled') {
      this.handled(message);
    } else if (turn?.status === 'uncertain') {
      this.ledger.delivery(message, 'uncertain');
    }
  }

  /**
   * Open a valid source session or disable undeliverable results.
   * @param message - The message whose source must resume.
   * @returns Whether the source has a usable peer context.
   */
  async openSource(message: BotMessage): Promise<boolean> {
    const source = await this.ledger.sessions.get(message.sourceSessionId);

    if (!source || source.status === 'stopped') {
      this.ledger.delivery(message, 'disabled');

      return false;
    }

    try {
      await this.ledger.sessions.open(source.id);
    } catch {
      const peer = await this.ledger.sessions.peerContext(source.id);

      if (peer?.status !== 'interrupted') {
        this.ledger.delivery(message, 'disabled');

        return false;
      }
    }

    const peer = await this.ledger.sessions.peerContext(source.id);

    return peer !== null && !['failed', 'starting'].includes(peer.status);
  }

  /**
   * Atomically mark a pending result as sending.
   * @param message - The message whose delivery is pending.
   * @returns Whether this caller claimed delivery.
   */
  claim(message: BotMessage): boolean {
    return this.ledger.repo.transaction(() => {
      if (this.ledger.repo.get(message.id)?.deliveryStatus !== 'pending') return false;

      this.ledger.delivery(message, 'sending');

      return true;
    });
  }

  /**
   * Deliver one child result without replay after uncertain admission.
   * @param message - The completed or failed child message.
   */
  async deliverOne(message: BotMessage): Promise<void> {
    if (!(await this.openSource(message)) || !this.claim(message)) return;

    try {
      const accepted = await this.execution.submit(
        message,
        message.sourceSessionId,
        resultPrompt(message),
        true,
      );

      if ('disposition' in accepted) this.handled(message);
      else this.acknowledge(message, 'consumed');
    } catch (error) {
      // Only a definite rejection permits retry; a lost acknowledgement must never replay.
      if (error instanceof BotMessagingError) this.ledger.delivery(message, 'disabled');
      else if (error instanceof BotTurnRejectedError) this.ledger.delivery(message, 'pending');
      else this.acknowledge(message, 'uncertain');
    }
  }

  /**
   * Check parent liveness, source availability, and the tree wakeup budget.
   * @param message - The child with a result to deliver.
   * @returns Whether result delivery is permitted.
   */
  async eligible(message: BotMessage): Promise<boolean> {
    const owner = message.parentId ? this.ledger.repo.get(message.parentId) : null;

    if (!owner || !live.includes(owner.status)) return false;

    if (!(await this.ledger.available(await this.ledger.sourceAgent(message)))) return false;

    const wakes = this.ledger
      .tree(message)
      .filter((row) => ['consumed', 'uncertain'].includes(row.deliveryStatus)).length;

    return wakes < 48;
  }

  /**
   * Reconcile consumed results and deliver eligible pending results.
   */
  async deliver(): Promise<void> {
    for (const message of this.ledger.rows(['completed', 'failed'], ['consumed'])) {
      await this.checked(message, () => this.reconcile(message));
    }

    for (const message of this.ledger.rows(['completed', 'failed'], ['pending'])) {
      if (!(await this.eligible(message))) {
        this.ledger.delivery(message, 'disabled');
        continue;
      }

      await this.deliverOne(message);
    }
  }

  /**
   * Recover interrupted sends without replaying unconfirmed result prompts.
   */
  async recover(): Promise<void> {
    for (const message of this.ledger.rows(['completed', 'failed'], ['sending'])) {
      await this.checked(message, async () => {
        const turn = await this.turn(message);

        this.acknowledge(message, turn ? 'consumed' : 'uncertain');
      });
    }
  }
}
