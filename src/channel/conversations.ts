import { channelTime, channelTimestamp } from './time.ts';

import { beginAttempt } from './delivery/state.ts';

import type { ChannelsRepository } from './types.ts';

import type { Connection } from './connectionTypes.ts';

import type { Delivery, DeliveryPart } from './delivery/records.ts';

import type { ProviderResult } from './providerTypes.ts';

function conversationOutcome(result: ProviderResult, part: DeliveryPart): ProviderResult {
  if (result.state === 'sent' && result.messageKey !== part.payload.external_message_key)
    return { state: 'uncertain', error: 'invalid_thread_receipt' };
  if (
    result.state === 'rateLimited' &&
    (!Number.isFinite(result.retryAfterMs) || result.retryAfterMs < 0)
  )
    return { state: 'uncertain', error: 'invalid_retry_after' };

  return result;
}

interface ConversationDependencies {
  repository: ChannelsRepository;

  /**
   * Checks a conversation delivery's pinned route and credentials.
   * @param delivery - Conversation request to authorize.
   * @returns Current connection, or null if revoked.
   */
  authorize(delivery: Delivery): Promise<Connection | null>;

  /**
   * Creates or reconciles the exact requested provider thread.
   * @param connection - Authorized connection snapshot.
   * @param delivery - Pinned conversation request.
   * @param part - Claimed thread-creation part.
   * @param signal - Request cancellation signal.
   * @returns Verified thread receipt or safe failure outcome.
   */
  ensure(
    connection: Connection,
    delivery: Delivery,
    part: DeliveryPart,
    signal: AbortSignal,
  ): Promise<ProviderResult>;
  /**
   * Supplies thread-attempt timestamps and cooldown comparisons.
   * @returns Current time.
   */
  now?: () => Date;
}

async function runConversation(
  dependencies: ConversationDependencies,
  delivery: Delivery,
  connection: Connection,
  abort: AbortController,
) {
  const { repository: repo } = dependencies;
  const now = dependencies.now ?? (() => new Date());
  const part = delivery.parts[0];

  if (!part) {
    repo.updateDelivery(delivery.id, { state: 'rejected', error: 'invalid_thread_request' });

    return;
  }

  const sending = beginAttempt(part, now().toISOString());

  repo.updateDelivery(delivery.id, { parts: [sending] });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const interrupted = new Promise<ProviderResult>((resolve) => {
    const finish = () => resolve({ state: 'uncertain', error: 'thread_request_interrupted' });

    abort.signal.addEventListener('abort', finish, { once: true });
    timer = setTimeout(() => {
      abort.abort();
      finish();
    }, 16_000);
  });
  let result: ProviderResult;

  try {
    result = conversationOutcome(
      await Promise.race([
        dependencies.ensure(connection, delivery, sending, abort.signal),
        interrupted,
      ]),
      part,
    );
  } catch {
    result = { state: 'uncertain', error: 'thread_transport_failure' };
  } finally {
    clearTimeout(timer);
  }

  const current = repo.getDelivery(delivery.id);

  if (!current || current.state === 'cancelled' || current.parts[0]?.state !== 'sending') return;

  const finished = now().toISOString();
  const state = result.state === 'rateLimited' ? 'pending' : result.state;
  const history = sending.history.map((attempt, index) =>
    index === sending.history.length - 1
      ? {
          ...attempt,
          state: result.state === 'rateLimited' ? 'rate_limited' : result.state,
          error: result.state === 'uncertain' || result.state === 'rejected' ? result.error : null,
          updated_at: finished,
        }
      : attempt,
  );

  repo.transaction(() => {
    repo.updateDelivery(delivery.id, {
      state,
      current_part: state === 'sent' ? 1 : 0,
      error: result.state === 'uncertain' || result.state === 'rejected' ? result.error : null,
      parts: [
        {
          ...sending,
          state,
          history,
          updated_at: finished,
          message_key: result.state === 'sent' ? result.messageKey : null,
        },
      ],
    });

    const latest = repo.getConnection(connection.id);

    if (latest && result.state === 'rateLimited') {
      const deadline = Math.max(
        channelTime(latest.next_attempt_at ?? '') || 0,
        now().getTime() + Math.max(result.retryAfterMs, 1),
      );

      repo.updateConnection(connection.id, {
        next_attempt_at: channelTimestamp(new Date(deadline)),
      });
    }
  });
}

function recoverConversations(repo: ChannelsRepository, now: () => Date) {
  for (const delivery of repo.listDeliveries()) {
    if (
      delivery.purpose !== 'conversation' ||
      !delivery.parts.some((part) => ['sending', 'uncertain'].includes(part.state))
    )
      continue;

    const stamp = now().toISOString();

    repo.updateDelivery(delivery.id, {
      state: 'pending',
      parts: delivery.parts.map((part) => ({
        ...part,
        state: ['sending', 'uncertain'].includes(part.state) ? 'pending' : part.state,
        history: part.history.map((attempt) =>
          attempt.state === 'sending'
            ? { ...attempt, state: 'uncertain', updated_at: stamp }
            : attempt,
        ),
      })),
    });
  }
}

async function performConversation(
  dependencies: ConversationDependencies,
  delivery: Delivery,
  abort: AbortController,
  transports: Map<Promise<ProviderResult>, number>,
) {
  const { repository: repo } = dependencies;
  const connection = await dependencies.authorize(delivery);

  if (abort.signal.aborted || repo.getDelivery(delivery.id)?.state !== 'pending') return;
  if (!connection) {
    repo.updateDelivery(delivery.id, { state: 'cancelled', error: 'stale or revoked route' });

    return;
  }
  const now = dependencies.now?.() ?? new Date();

  if (connection.next_attempt_at && channelTime(connection.next_attempt_at) > now.getTime()) return;

  await runConversation(
    {
      ...dependencies,
      ensure: async (current, request, part, signal) => {
        let transport: Promise<ProviderResult> | undefined;

        try {
          transport = dependencies.ensure(current, request, part, signal);
          transports.set(transport, request.id);

          return await transport;
        } finally {
          if (transport) transports.delete(transport);
        }
      },
    },
    delivery,
    connection,
    abort,
  );
}

/**
 * Creates a bounded owner for exact-thread creation and reconciliation.
 * @param dependencies - Repository, route authorization, provider transport and clock.
 * @returns Recovery, scan, revocation and shutdown API.
 */
export function createConversationWorker(dependencies: ConversationDependencies) {
  const { repository: repo } = dependencies;
  const now = dependencies.now ?? (() => new Date());
  const active = new Map<number, { abort: AbortController; work: Promise<void> }>();
  const transports = new Map<Promise<ProviderResult>, number>();
  let closed = false;

  /**
   * Reopens the worker and makes interrupted thread requests eligible for reconciliation.
   */
  function recover() {
    closed = false;
    recoverConversations(repo, now);
  }

  function available(delivery: Delivery) {
    return (
      !closed &&
      !active.has(delivery.id) &&
      active.size < 2 &&
      delivery.parts[0]?.state !== 'sending'
    );
  }

  function dispatch(delivery: Delivery) {
    if (delivery.purpose !== 'conversation' || !available(delivery)) return;

    const abort = new AbortController();
    const work = Promise.resolve()
      .then(() => performConversation(dependencies, delivery, abort, transports))
      .finally(() => {
        active.delete(delivery.id);
      });

    active.set(delivery.id, { abort, work });
  }

  /**
   * Dispatches eligible thread requests and waits for current attempts.
   * @returns Resolves after the current attempt pool finishes.
   * @throws {Error} If authorization or persistence fails.
   */
  async function tick() {
    if (closed) return;

    for (const delivery of repo.listDeliveries(['pending'])) dispatch(delivery);

    await Promise.all([...active.values()].map((job) => job.work));
  }

  /**
   * Aborts active thread requests for a revoked connection.
   * @param connectionId - Connection whose requests lost authority.
   */
  function revoke(connectionId: number) {
    for (const [id, job] of active)
      if (repo.getDelivery(id)?.connection_id === connectionId) job.abort.abort();
  }

  /**
   * Fences dispatch, aborts requests and waits for recorded outcomes.
   * @returns Resolves after current attempts settle.
   * @throws {Error} If outcome persistence fails.
   */
  async function stop() {
    closed = true;

    for (const job of active.values()) job.abort.abort();

    await Promise.all([...active.values()].map((job) => job.work));
  }

  /**
   * Aborts selected requests and waits for workers and transports.
   * @param ids - Already-cancelled delivery IDs.
   * @returns Resolves when selected work settles.
   * @throws {Error} If persistence fails.
   */
  async function cancel(ids: Array<number>) {
    const jobs = ids.flatMap((id) => active.get(id) ?? []);

    for (const job of jobs) job.abort.abort();

    await Promise.all(jobs.map((job) => job.work));
    await Promise.allSettled(
      [...transports].filter(([, id]) => ids.includes(id)).map(([work]) => work),
    );
  }

  return { recover, tick, revoke, stop, cancel };
}
