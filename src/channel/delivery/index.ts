import { channelTime } from '../time.ts';

import type { Connection } from '../connectionTypes.ts';

import type { Delivery, DeliveryPart } from './records.ts';

import {
  beginAttempt,
  currentRoute,
  earlierDelivery,
  finishAttempt,
  pendingPart,
  recoverDeliveries,
  supportedDelivery,
} from './state.ts';

import type {
  DeliveryOutcome,
  DeliveryRepository,
  DeliveryWorker,
  DeliveryWorkerDependencies,
} from './types.ts';

export type {
  DeliveryOutcome,
  DeliveryRepository,
  DeliveryWorker,
  DeliveryWorkerDependencies,
} from './types.ts';

interface ActiveSend {
  delivery: Delivery;
  connection: Connection;
  controller: AbortController;
  /**
   * Interrupts transport and records an uncertain outcome.
   * @param reason - Sanitized interruption code.
   */
  cancel: (reason: string) => void;
  interrupted: Promise<DeliveryOutcome>;
  done: Promise<void>;
}

class DeliveryRunner implements DeliveryWorker {
  private readonly repository: DeliveryRepository;
  private readonly now: () => Date;
  private readonly active = new Map<number, ActiveSend>();
  private readonly transports = new Map<Promise<DeliveryOutcome>, number>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private initialized = false;
  private running = false;
  private stopped = false;
  private faulted = false;

  /**
   * Creates one durable send owner with bounded concurrency.
   * @param dependencies - Repository, authority check, transport and optional clock.
   */
  constructor(private readonly dependencies: DeliveryWorkerDependencies) {
    this.repository = dependencies.repository;
    this.now = dependencies.now ?? (() => new Date());
  }

  /**
   * Marks interrupted sends uncertain without replaying conversation work.
   * @throws {Error} If sends are active or persistence fails.
   */
  recover(): void {
    if (this.active.size) throw new Error('delivery_worker_busy');
    recoverDeliveries(this.repository, this.now().toISOString());
    this.initialized = true;
  }

  private stillAuthorized(task: ActiveSend): boolean {
    const connection = currentRoute(task.delivery, this.repository);

    return (
      connection?.state === 'connected' &&
      connection.credential_fingerprint === task.connection.credential_fingerprint &&
      connection.bot_id === task.connection.bot_id
    );
  }

  private terminate(delivery: Delivery, state: 'cancelled' | 'rejected', error: string): void {
    this.repository.updateDelivery(delivery.id, { state, error });
  }

  private eligible(delivery: Delivery): Connection | undefined {
    const connection = currentRoute(delivery, this.repository);

    if (!connection) {
      this.terminate(delivery, 'cancelled', 'stale_or_revoked_route');

      return undefined;
    }
    if (!supportedDelivery(delivery, connection)) {
      this.terminate(delivery, 'rejected', 'unsupported_delivery');

      return undefined;
    }
    if (connection.state !== 'connected') return undefined;
    if (
      connection.next_attempt_at &&
      channelTime(connection.next_attempt_at) > this.now().getTime()
    )
      return undefined;
    if (earlierDelivery(delivery, this.repository)) return undefined;

    return connection;
  }

  private claim(task: ActiveSend): { delivery: Delivery; part: DeliveryPart } | undefined {
    if (task.controller.signal.aborted || this.stopped || this.faulted) return undefined;

    return this.repository.transaction(() => {
      const delivery = this.repository.getDelivery(task.delivery.id);

      if (!delivery || delivery.state !== 'pending' || !this.eligible(delivery)) return undefined;

      const authority = this.dependencies.authorize(delivery);

      if (authority === 'deferred') return undefined;
      if (authority === 'revoked' || !this.stillAuthorized(task)) {
        this.terminate(delivery, 'cancelled', 'stale_or_revoked_route');

        return undefined;
      }

      const part = pendingPart(delivery, this.repository);

      if (!part) return undefined;

      const sending = beginAttempt(part, this.now().toISOString());
      const saved = this.repository.updateDelivery(delivery.id, {
        parts: delivery.parts.map((item) => (item.position === part.position ? sending : item)),
      });

      return { delivery: saved, part: sending };
    });
  }

  private async perform(task: ActiveSend): Promise<void> {
    const claimed = this.claim(task);

    if (!claimed) return;

    const { delivery, part } = claimed;

    if (this.dependencies.authorize(delivery) !== 'authorized' || !this.stillAuthorized(task)) {
      this.repository.transaction(() => {
        finishAttempt({
          repository: this.repository,
          delivery,
          part,
          outcome: { state: 'rejected', error: 'revoked_before_send' },
          now: this.now(),
        });
        this.terminate(delivery, 'cancelled', 'stale_or_revoked_route');
      });

      return;
    }

    const timeout = setTimeout(() => task.cancel('send_timeout'), 16_000);

    try {
      const result = await Promise.race([
        this.invoke(delivery, part, task.controller.signal),
        task.interrupted,
      ]);

      finishAttempt({
        repository: this.repository,
        delivery,
        part,
        outcome: result,
        now: this.now(),
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  private async invoke(
    delivery: Delivery,
    part: DeliveryPart,
    signal: AbortSignal,
  ): Promise<DeliveryOutcome> {
    let transport: Promise<DeliveryOutcome> | undefined;

    try {
      transport = this.dependencies.send(delivery, part, signal);
      this.transports.set(transport, delivery.id);

      return await transport;
    } catch {
      return { state: 'uncertain', error: 'transport_failure' };
    } finally {
      if (transport) this.transports.delete(transport);
    }
  }

  private reportFailure(): void {
    this.faulted = true;

    for (const task of this.active.values()) task.cancel('worker_failure');

    // Neither provider exceptions nor persistence exceptions may expose secrets.
    this.dependencies.onError?.(new Error('delivery_worker_failed'));
  }

  private launch(delivery: Delivery, connection: Connection): void {
    const controller = new AbortController();
    let interrupt: (outcome: DeliveryOutcome) => void = () => {};
    const interrupted = new Promise<DeliveryOutcome>((resolve) => {
      interrupt = resolve;
    });
    const task: ActiveSend = {
      delivery,
      connection,
      controller,
      interrupted,
      done: Promise.resolve(),
      /**
       * Releases the send wait with uncertainty and aborts its transport.
       * @param reason - Sanitized interruption code.
       */
      cancel(reason) {
        interrupt({ state: 'uncertain', error: reason });
        controller.abort();
      },
    };

    this.active.set(delivery.id, task);
    task.done = Promise.resolve()
      .then(() => this.perform(task))
      .catch(() => {
        this.reportFailure();
        throw new Error('delivery_worker_failed');
      })
      .finally(() => {
        this.active.delete(delivery.id);
      });
    void task.done.catch(() => {});
  }

  private dispatch(delivery: Delivery): void {
    if (delivery.purpose === 'conversation' || this.active.has(delivery.id)) return;

    const connection = this.eligible(delivery);

    if (!connection || this.active.size >= 8) return;

    const reactions = [...this.active.values()].filter(
      (task) => task.delivery.purpose === 'lifecycle',
    ).length;

    if (delivery.purpose === 'lifecycle' && reactions >= 2) return;
    this.launch(delivery, connection);
  }

  private scan(): void {
    if (this.stopped) return;
    if (this.faulted) throw new Error('delivery_worker_failed');
    if (!this.initialized) this.recover();

    for (const task of this.active.values()) {
      if (
        !this.stillAuthorized(task) ||
        this.dependencies.authorize(task.delivery) !== 'authorized'
      )
        task.cancel('revoked_during_send');
    }

    const pending = this.repository.listDeliveries(['pending']).sort((a, b) => a.id - b.id);

    pending.forEach((delivery) => this.dispatch(delivery));
  }

  private schedule(): void {
    if (!this.running || this.faulted) return;
    this.timer = setTimeout(() => {
      try {
        this.scan();
      } catch {
        this.reportFailure();
      }

      this.schedule();
    }, 1_000);
    this.timer.unref();
  }

  /**
   * Scans eligible work and waits for the active send tasks.
   * @returns Resolves after current tasks settle.
   * @throws {Error} If the worker is faulted or persistence fails.
   */
  async tick(): Promise<void> {
    try {
      this.scan();
    } catch {
      this.reportFailure();
      throw new Error('delivery_worker_failed');
    }

    await Promise.all([...this.active.values()].map((task) => task.done));
  }

  /**
   * Starts immediate and timed scans without waiting for transport completion.
   * @returns Resolves after the first scan.
   * @throws {Error} If the worker is faulted or persistence fails.
   */
  async start(): Promise<void> {
    if (this.running) return;
    this.stopped = false;

    try {
      this.scan();
    } catch {
      this.reportFailure();
      throw new Error('delivery_worker_failed');
    }

    this.running = true;
    this.schedule();
  }

  /**
   * Aborts selected work without scanning or waiting for unrelated sends.
   * @param ids - Already-cancelled delivery IDs.
   * @returns Resolves after workers and even interrupted transports settle.
   * @throws {Error} If outcome persistence fails.
   */
  async cancel(ids: Array<number>): Promise<void> {
    const tasks = ids.flatMap((id) => this.active.get(id) ?? []);

    for (const task of tasks) task.cancel('bot_deleted');

    await Promise.all(tasks.map((task) => task.done));
    await Promise.allSettled(
      [...this.transports].filter(([, id]) => ids.includes(id)).map(([work]) => work),
    );
  }

  /**
   * Aborts sends and waits for their durable outcomes.
   * @returns Resolves after owned tasks settle.
   * @throws {Error} If a send task failed during persistence.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    this.running = false;
    if (this.timer) clearTimeout(this.timer);

    for (const task of this.active.values()) task.cancel('worker_stopped');

    const results = await Promise.allSettled([...this.active.values()].map((task) => task.done));

    this.initialized = false;
    if (results.some((result) => result.status === 'rejected'))
      throw new Error('delivery_worker_failed');
  }
}

/**
 * Creates the lifecycle API for one durable delivery owner.
 * @param dependencies - Repository, pinned authority check, transport and optional clock.
 * @returns Worker with explicit scan, recovery and shutdown control.
 */
export function createDeliveryWorker(dependencies: DeliveryWorkerDependencies): DeliveryWorker {
  const runner = new DeliveryRunner(dependencies);

  return {
    /**
     * Starts immediate and timed delivery scans.
     * @returns Resolves after the first scan.
     * @throws {Error} If worker persistence fails.
     */
    start: () => runner.start(),

    /**
     * Drains selected workers and transports before deletion.
     * @param ids - Already-cancelled delivery IDs.
     * @returns Resolves after selected work settles.
     * @throws {Error} If outcome persistence fails.
     */
    cancel: (ids) => runner.cancel(ids),

    /**
     * Aborts sends and records their outcomes before stopping.
     * @returns Resolves after owned tasks settle.
     * @throws {Error} If outcome persistence fails.
     */
    stop: () => runner.stop(),

    /**
     * Runs one scan and waits for current send tasks.
     * @returns Resolves when current tasks finish.
     * @throws {Error} If the worker is faulted or persistence fails.
     */
    tick: () => runner.tick(),

    /**
     * Marks interrupted sends uncertain before scanning.
     * @throws {Error} If sends are active or persistence fails.
     */
    recover: () => runner.recover(),
  };
}
