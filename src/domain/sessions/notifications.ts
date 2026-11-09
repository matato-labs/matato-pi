import { capMessage, capText } from './state.ts';

import { waitingStatuses } from './turns.ts';

import type { SessionListener, SessionNotification, SessionUpdate, Turn } from './types.ts';

type QueuedNotification = { notification: SessionNotification; bytes: number };

type Subscriber = {
  /**
   * Deliver a cloned notification to this subscriber.
   * @param notification - The sequenced session update.
   * @returns Nothing, or a promise that settles after delivery.
   */
  listener: SessionListener;

  queue: Array<QueuedNotification>;
  queuedBytes: number;
  draining: boolean;
  closed: boolean;

  /**
   * Unsubscribe and discard queued notifications.
   */
  dispose(): void;
};

export class SessionNotifications {
  readonly sequences = new Map<string, number>();

  readonly waiters = new Map<
    string,
    Set<{
      /**
       * Complete a turn waiter after terminal or uncertain progress.
       * @param turn - The latest durable turn.
       */
      resolve(turn: Turn): void;

      /**
       * Reject a turn waiter and remove its abort listener.
       * @param error - The reason the wait cannot continue.
       */
      reject(error: Error): void;
    }>
  >();

  private readonly listeners = new Map<string, Set<Subscriber>>();

  /**
   * Create sequenced notifications and turn waits with error reporting.
   * @param report - The callback for failed subscriber delivery.
   */
  constructor(
    private readonly report: (error: Error) => void,
    private readonly capture?: (
      id: string,
      sequence: number,
      update: SessionUpdate,
    ) => Pick<SessionNotification, 'change' | 'metadata'>,
  ) {}

  /**
   * Queue a sequenced update without waiting for subscribers.
   * @param id - The session ID.
   * @param update - The session update to publish.
   */
  publish = (id: string, update: SessionUpdate): void => {
    const sequence = (this.sequences.get(id) ?? 0) + 1;

    this.sequences.set(id, sequence);

    const captured = this.capture?.(id, sequence, update);
    const subscribers = this.listeners.get(id);

    if (!subscribers?.size) return;

    const normalized =
      update.type === 'snapshot'
        ? { ...update, snapshot: { ...update.snapshot, sequence } }
        : update;
    const notification = { sessionId: id, sequence, update: normalized, ...captured };
    const bytes = new TextEncoder().encode(JSON.stringify(notification)).length;

    for (const subscriber of subscribers) {
      this.queueNotification(subscriber, { notification, bytes });
      if (!subscriber.draining) void this.flush(subscriber);
    }
  };

  private queueNotification(subscriber: Subscriber, entry: QueuedNotification): void {
    if (subscriber.queue.length >= 128 || subscriber.queuedBytes + entry.bytes > 2_097_152) {
      subscriber.queue = [
        {
          notification: {
            sessionId: entry.notification.sessionId,
            sequence: entry.notification.sequence,
            update: { type: 'resync' },
          },
          bytes: 0,
        },
      ];
      subscriber.queuedBytes = 0;

      return;
    }

    subscriber.queue.push(entry);
    subscriber.queuedBytes += entry.bytes;
  }

  private async flush(subscriber: Subscriber): Promise<void> {
    subscriber.draining = true;
    // Yield so publishing never waits for browser/network consumers.
    await Promise.resolve();

    try {
      while (!subscriber.closed && subscriber.queue.length) {
        const entry = subscriber.queue.shift()!;

        subscriber.queuedBytes -= entry.bytes;
        await subscriber.listener(structuredClone(entry.notification));
      }
    } catch (error) {
      subscriber.dispose();
      if (error instanceof Error) this.report(error);
    } finally {
      subscriber.draining = false;
    }
  }

  /**
   * Subscribe to bounded, serialized session notifications.
   * @param id - The session ID.
   * @param listener - The callback that receives cloned notifications.
   * @returns A disposer that removes the subscription and queued updates.
   */
  subscribe = (id: string, listener: SessionListener): (() => void) => {
    let group = this.listeners.get(id);

    if (!group) {
      group = new Set();
      this.listeners.set(id, group);
    }

    const subscriber: Subscriber = {
      listener,
      queue: [],
      queuedBytes: 0,
      draining: false,
      closed: false,
      dispose: () => {
        subscriber.closed = true;
        subscriber.queue = [];
        subscriber.queuedBytes = 0;
        group.delete(subscriber);
        if (!group.size) this.listeners.delete(id);
      },
    };

    group.add(subscriber);

    return subscriber.dispose;
  };

  /**
   * Resolve finished turn waits and publish a bounded turn update.
   * @param turn - The updated turn, or null when no update occurred.
   */
  notifyTurn = (turn: Turn | null): void => {
    if (!turn) return;

    if (!waitingStatuses.includes(turn.status)) {
      for (const waiter of this.waiters.get(turn.id) ?? []) waiter.resolve(turn);

      this.waiters.delete(turn.id);
    }

    this.publish(turn.session_id, {
      type: 'turn',
      turn: {
        ...turn,
        input: { message: capText(turn.input.message) },
        result: turn.result ? capMessage(turn.result) : null,
      },
    });
  };

  /**
   * Wait until a turn leaves queued, dispatching, running, or waiting state.
   * @param turn - The current durable turn.
   * @param options - The optional abort signal for this wait only.
   * @returns The first nonwaiting turn state.
   * @throws An error if the signal aborts or the waiter is explicitly rejected.
   */
  waitTurn(turn: Turn, options: { signal?: AbortSignal }): Promise<Turn> {
    if (!waitingStatuses.includes(turn.status)) return Promise.resolve(turn);

    if (options.signal?.aborted) return Promise.reject(new Error('Turn wait aborted'));

    const id = turn.id;

    return new Promise<Turn>((resolve, reject) => {
      const cleanup = () => {
        options.signal?.removeEventListener('abort', abort);

        const group = this.waiters.get(id);

        group?.delete(waiter);
        if (!group?.size) this.waiters.delete(id);
      };
      const waiter = {
        resolve: (value: Turn) => {
          cleanup();
          resolve(value);
        },
        reject: (error: Error) => {
          cleanup();
          reject(error);
        },
      };
      const abort = () => waiter.reject(new Error('Turn wait aborted'));
      const group = this.waiters.get(id) ?? new Set();

      group.add(waiter);
      this.waiters.set(id, group);
      options.signal?.addEventListener('abort', abort, { once: true });
    });
  }

  /**
   * Reject and remove all waiters for a turn.
   * @param id - The turn ID.
   * @param message - The rejection message.
   */
  rejectWaiters = (id: string, message: string): void => {
    for (const waiter of this.waiters.get(id) ?? []) waiter.reject(new Error(message));

    this.waiters.delete(id);
  };

  /**
   * Close subscriptions and discard queued notifications.
   */
  close(): void {
    [...this.listeners.values()]
      .flatMap((group) => [...group])
      .forEach((subscriber) => {
        subscriber.closed = true;
        subscriber.queue = [];
      });
    this.listeners.clear();
  }
}
