import type { BotMessages, BotMessagesDependencies, BotSessionEvent } from './types.js';
import { BotLedger } from './ledger.js';
import { BotAdmission } from './admission.js';
import { BotExecution } from './execution.js';
import { BotDelivery } from './delivery.js';
import { validateMessage } from './validation.js';

class BotWorker {
  queue = Promise.resolve();
  timer: ReturnType<typeof setTimeout> | undefined;
  active = false;
  lifecycle = 0;
  readonly pendingActivity = new Map<string, Promise<void>>();
  readonly execution;
  readonly delivery;

  constructor(
    readonly ledger: BotLedger,
    readonly dependencies: BotMessagesDependencies,
  ) {
    this.execution = new BotExecution(ledger);
    this.delivery = new BotDelivery(ledger, this.execution);
  }

  serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }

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

  async tick(): Promise<void> {
    await this.execution.maintain();
    await this.execution.dispatch();
    await this.delivery.deliver();
  }

  async recover(): Promise<void> {
    await this.delivery.recover();
    await this.execution.recover();
  }

  report(error: Error): void {
    if (this.dependencies.onWorkerError) this.dependencies.onWorkerError(error);
    else console.error('Bot messages worker failed', error);
  }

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

  async stop(): Promise<void> {
    this.active = false;
    this.lifecycle++;
    if (this.timer) clearTimeout(this.timer);
    await this.queue;
    this.execution.activity.clear();
  }
}

export function createBotMessages(dependencies: BotMessagesDependencies): BotMessages {
  const ledger = new BotLedger(dependencies);
  const admission = new BotAdmission(ledger);
  const worker = new BotWorker(ledger, dependencies);
  return {
    listBots: (source) => admission.listBots(source),
    sendMessage: async (source, params) => {
      validateMessage(params);
      const initial = await ledger.context(source);
      return worker.serial(() => admission.send(source, params, initial));
    },
    messageStatus: (source, params) => admission.messageStatus(source, params),
    listThreads: (source) => admission.listThreads(source),
    tick: () => worker.serial(() => worker.tick()),
    recover: () => worker.serial(() => worker.recover()),
    onSessionEvent: (id, generation, event) => worker.event(id, generation, event),
    start: () => worker.start(),
    stop: () => worker.stop(),
  };
}
