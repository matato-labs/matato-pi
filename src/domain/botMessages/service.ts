import type { BotMessages, BotMessagesDependencies, BotSessionEvent } from './types.ts';

import { BotLedger } from './ledger.ts';

import { BotAdmission } from './admission.ts';

import { BotExecution } from './execution.ts';

import { BotDelivery } from './delivery.ts';

import { validateMessage } from './validation.ts';

class BotWorker {
  queue = Promise.resolve();

  timer: ReturnType<typeof setTimeout> | undefined;

  active = false;

  lifecycle = 0;

  readonly pendingActivity = new Map<string, Promise<void>>();

  readonly execution;

  readonly delivery;

  /**
   * Create execution and delivery workers sharing one ledger.
   * @param ledger - The shared messaging ledger.
   * @param dependencies - The messaging adapters and worker error callback.
   */
  constructor(
    readonly ledger: BotLedger,
    readonly dependencies: BotMessagesDependencies,
  ) {
    this.execution = new BotExecution(ledger);
    this.delivery = new BotDelivery(ledger, this.execution);
  }

  /**
   * Serialize an operation while keeping the queue usable after failures.
   * @param operation - The asynchronous operation to enqueue.
   * @returns The operation result.
   * @throws The operation error propagates to its caller.
   */
  serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);

    this.queue = result.then(
      () => {},
      () => {},
    );

    return result;
  }

  /**
   * Serialize session events and coalesce concurrent activity updates.
   * @param id - The emitting session ID.
   * @param generation - The emitting runtime generation.
   * @param event - The runtime event.
   */
  event(id: string, generation: string, event: BotSessionEvent): Promise<void> {
    if (event.type !== 'activity')
      return this.serial(() => this.execution.onSessionEvent(id, generation, event));

    const key = JSON.stringify([id, generation]);
    const pending = this.pendingActivity.get(key);

    if (pending) return pending;

    const task = this.serial(() => this.execution.onSessionEvent(id, generation, event));

    this.pendingActivity.set(key, task);

    return task.finally(() => this.pendingActivity.delete(key));
  }

  /**
   * Run message maintenance, dispatch, and result delivery in order.
   */
  async tick(): Promise<void> {
    await this.execution.maintain();
    await this.execution.dispatch();
    await this.delivery.deliver();
  }

  /**
   * Recover pending result delivery before recipient execution.
   */
  async recover(): Promise<void> {
    await this.delivery.recover();
    await this.execution.recover();
  }

  /**
   * Report worker errors through the configured callback or console.
   * @param error - The worker failure.
   */
  report(error: Error): void {
    if (this.dependencies.onWorkerError) this.dependencies.onWorkerError(error);
    else console.error('Bot messages worker failed', error);
  }

  /**
   * Schedule the next worker tick only for the active lifecycle.
   * @param token - The lifecycle token captured at startup.
   */
  schedule(token: number): void {
    if (!this.active || token !== this.lifecycle) return;

    this.timer = setTimeout(() => {
      void this.serial(() => this.tick())
        .catch((error) =>
          this.report(error instanceof Error ? error : new Error('Bot messages worker failed')),
        )
        .finally(() => this.schedule(token));
    }, 1000);
    this.timer.unref?.();
  }

  /**
   * Recover durable work, run the first tick, and start periodic processing.
   * @throws An error if initial recovery or processing fails.
   */
  async start(): Promise<void> {
    if (this.active) return;

    this.active = true;

    const token = ++this.lifecycle;

    try {
      await this.serial(async () => {
        await this.recover();
        await this.tick();
      });
      this.schedule(token);
    } catch (error) {
      this.active = false;
      throw error;
    }
  }

  /**
   * Stop future ticks, await queued work, and clear activity state.
   */
  async stop(): Promise<void> {
    this.active = false;
    this.lifecycle++;
    if (this.timer) clearTimeout(this.timer);

    await this.queue;
    this.execution.activity.clear();
  }
}

/**
 * Create the serialized durable bot-messaging API.
 * @param dependencies - The messaging repository, agent/session adapters, and callbacks.
 * @returns The message admission and worker lifecycle API.
 */
export function createBotMessages(dependencies: BotMessagesDependencies): BotMessages {
  const ledger = new BotLedger(dependencies);
  const admission = new BotAdmission(ledger);
  const worker = new BotWorker(ledger, dependencies);

  return {
    exclusive: (operation) => worker.serial(operation),

    /**
     * List available peer bots and their activity.
     * @param source - The active source session ID.
     * @returns The active bot roster excluding the caller.
     * @throws BotMessagingError if the source context is invalid.
     */
    listBots: (source) => admission.listBots(source),

    /**
     * Validate and atomically admit messages to distinct peer bots.
     * @param source - The active source session ID.
     * @param params - The targets, content, and supported send options.
     * @returns The admitted message receipts.
     * @throws BotMessagingError for invalid options, ownership, recipients, or message-tree limits.
     */
    sendMessage: async (source, params) => {
      validateMessage(params);

      const initial = await ledger.context(source);

      return worker.serial(() => admission.send(source, params, initial));
    },

    /**
     * Read source-visible message receipts without long polling.
     * @param source - The source session ID.
     * @param params - The optional message ID and zero wait duration.
     * @returns The selected message receipt or all live receipts.
     * @throws BotMessagingError for an invalid source context or query.
     */
    messageStatus: (source, params) => admission.messageStatus(source, params),

    /**
     * List owned and message-opened threads visible to the source bot.
     * @param source - The source session ID.
     * @returns The threads and their message receipts.
     * @throws BotMessagingError if the source context is invalid.
     */
    listThreads: (source) => admission.listThreads(source),

    /**
     * Serialize one maintenance, dispatch, and result-delivery pass.
     */
    tick: () => worker.serial(() => worker.tick()),

    /**
     * Serialize recovery of interrupted execution and result delivery.
     */
    recover: () => worker.serial(() => worker.recover()),

    /**
     * Forward events after durable turn persistence, fencing stale runtime generations.
     * @param id - The emitting session ID.
     * @param generation - The emitting runtime generation.
     * @param event - The observed runtime event.
     */
    onSessionEvent: (id, generation, event) => worker.event(id, generation, event),

    /**
     * Recover durable messages and start periodic worker ticks.
     * @throws An error if initial recovery or processing fails.
     */
    start: () => worker.start(),

    /**
     * Stop future worker ticks and wait for queued work.
     */
    stop: () => worker.stop(),
  };
}
