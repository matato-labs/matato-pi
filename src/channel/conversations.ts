import { channelTime, channelTimestamp } from './time.js';
import type {
  ChannelsRepository,
  Connection,
  Delivery,
  DeliveryPart,
  ProviderResult,
} from './types.js';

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
  authorize(delivery: Delivery): Promise<Connection | null>;
  ensure(
    connection: Connection,
    delivery: Delivery,
    part: DeliveryPart,
    signal: AbortSignal,
  ): Promise<ProviderResult>;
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
  const stamp = now().toISOString();
  const sending = {
    ...part,
    state: 'sending',
    attempts: part.attempts + 1,
    updated_at: stamp,
    history: [
      ...part.history,
      { state: 'sending', error: null, inserted_at: stamp, updated_at: stamp },
    ],
  };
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
  if (!current || current.parts[0]?.state !== 'sending') return;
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

export function createConversationWorker(dependencies: ConversationDependencies) {
  const { repository: repo } = dependencies;
  const now = dependencies.now ?? (() => new Date());
  const active = new Map<number, { abort: AbortController; work: Promise<void> }>();
  let closed = false;
  function recover() {
    closed = false;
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
  function available(delivery: Delivery) {
    return (
      !closed &&
      !active.has(delivery.id) &&
      active.size < 2 &&
      delivery.parts[0]?.state !== 'sending'
    );
  }
  async function dispatch(delivery: Delivery) {
    if (delivery.purpose !== 'conversation' || !available(delivery)) return;
    const connection = await dependencies.authorize(delivery);
    if (!connection) {
      repo.updateDelivery(delivery.id, { state: 'cancelled', error: 'stale or revoked route' });
      return;
    }
    if (!available(delivery)) return;
    if (connection.next_attempt_at && channelTime(connection.next_attempt_at) > now().getTime())
      return;
    const abort = new AbortController();
    const work = runConversation(dependencies, delivery, connection, abort).finally(() => {
      active.delete(delivery.id);
    });
    active.set(delivery.id, { abort, work });
  }
  async function tick() {
    if (closed) return;
    for (const delivery of repo.listDeliveries(['pending'])) await dispatch(delivery);
    await Promise.all([...active.values()].map((job) => job.work));
  }
  function revoke(connectionId: number) {
    for (const [id, job] of active)
      if (repo.getDelivery(id)?.connection_id === connectionId) job.abort.abort();
  }
  async function stop() {
    closed = true;
    for (const job of active.values()) job.abort.abort();
    await Promise.all([...active.values()].map((job) => job.work));
  }
  return { recover, tick, revoke, stop };
}
