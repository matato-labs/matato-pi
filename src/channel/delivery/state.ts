import { channelTime, channelTimestamp } from '../time.js';
import type { Connection, Delivery, DeliveryPart } from '../types.js';
import type { DeliveryOutcome, DeliveryRepository } from './types.js';

export function physicalDestination(delivery: Delivery, repository: DeliveryRepository): string {
  const provider = repository.getConnection(delivery.connection_id)?.provider;
  const route = delivery.destination;
  if (provider === 'discord')
    return JSON.stringify([provider, route.thread_key || route.channel_key]);
  if (provider === 'telegram')
    return JSON.stringify([provider, route.channel_key, route.thread_key || '']);
  return JSON.stringify([delivery.connection_id, route.physical_key || route]);
}

export function earlierDelivery(delivery: Delivery, repository: DeliveryRepository): boolean {
  const destination = physicalDestination(delivery, repository);
  return repository.listDeliveries().some((other) => {
    if (other.connection_id !== delivery.connection_id || other.id >= delivery.id) return false;
    if (physicalDestination(other, repository) !== destination) return false;
    return blocksLane(other, delivery.purpose);
  });
}

function blocksLane(other: Delivery, purpose: string): boolean {
  if (purpose === 'lifecycle') {
    return (
      other.purpose === 'lifecycle' &&
      (other.state === 'pending' || other.parts.some((part) => part.state === 'sending'))
    );
  }
  if (other.purpose === 'lifecycle') return false;
  return (
    ['awaiting_result', 'pending', 'uncertain'].includes(other.state) ||
    other.parts.some((part) => ['sending', 'uncertain'].includes(part.state))
  );
}

export function currentRoute(
  delivery: Delivery,
  repository: DeliveryRepository,
): Connection | undefined {
  const connection = repository.getConnection(delivery.connection_id);
  if (!connection?.enabled || connection.epoch !== delivery.connection_epoch) return undefined;
  if (delivery.binding_id !== null)
    return currentBinding(delivery, repository) ? connection : undefined;
  if (delivery.purpose !== 'explicit') return undefined;
  const route = delivery.destination;
  const verified = repository
    .listBindings(connection.id)
    .some(
      (binding) =>
        binding.state === 'active' &&
        binding.channel_key === route.channel_key &&
        binding.guild_key === (route.guild_key || '') &&
        binding.thread_key === (route.thread_key || ''),
    );
  return verified ? connection : undefined;
}

function currentBinding(delivery: Delivery, repository: DeliveryRepository): boolean {
  const binding = repository.getBinding(delivery.binding_id!);
  return (
    binding?.connection_id === delivery.connection_id &&
    binding.state === 'active' &&
    binding.epoch === delivery.binding_epoch
  );
}

export function supportedDelivery(delivery: Delivery, connection: Connection): boolean {
  if (delivery.purpose === 'lifecycle') {
    return connection.provider === 'discord'
      ? ['reaction_add', 'reaction_remove'].includes(delivery.operation)
      : delivery.operation === 'reaction_set';
  }
  if (!['explicit', 'action', 'information', 'reply'].includes(delivery.purpose)) return false;
  return (
    delivery.operation === 'send' ||
    (delivery.operation === 'upload' && connection.provider === 'discord')
  );
}

export function recoverDeliveries(repository: DeliveryRepository, now: string): void {
  repository.transaction(() => {
    for (const delivery of repository.listDeliveries()) {
      if (delivery.purpose === 'conversation') continue;
      let changed = false;
      const parts = delivery.parts.map((part) => {
        if (
          part.state !== 'sending' &&
          !part.history.some((attempt) => attempt.state === 'sending')
        )
          return part;
        changed = true;
        return {
          ...part,
          state: 'uncertain',
          updated_at: now,
          history: part.history.map((attempt) =>
            attempt.state === 'sending'
              ? { ...attempt, state: 'uncertain', error: 'interrupted_send', updated_at: now }
              : attempt,
          ),
        };
      });
      const ambiguous = parts.some((part) => part.state === 'uncertain');
      if (!changed && !(ambiguous && delivery.state !== 'uncertain')) continue;
      repository.updateDelivery(delivery.id, {
        parts,
        ...(ambiguous ? { state: 'uncertain', error: 'interrupted_send' } : {}),
      });
    }
  });
}

export function pendingPart(
  delivery: Delivery,
  repository: DeliveryRepository,
): DeliveryPart | undefined {
  const part = delivery.parts[delivery.current_part];
  if (!part) {
    repository.updateDelivery(delivery.id, { state: 'sent' });
    return undefined;
  }
  if (part.state === 'sending') return undefined;
  if (part.state === 'uncertain' || part.state === 'rejected') {
    repository.updateDelivery(delivery.id, {
      state: part.state,
      error: 'recorded_provider_outcome',
    });
    return undefined;
  }
  if (part.state === 'sent') {
    repository.updateDelivery(delivery.id, { current_part: delivery.current_part + 1 });
    return undefined;
  }
  if (part.state !== 'pending' || part.position !== delivery.current_part) {
    repository.updateDelivery(delivery.id, { state: 'rejected', error: 'invalid_part_order' });
    return undefined;
  }
  return part;
}

export function beginAttempt(part: DeliveryPart, now: string): DeliveryPart {
  return {
    ...part,
    state: 'sending',
    attempts: part.attempts + 1,
    updated_at: now,
    history: [
      ...part.history,
      { state: 'sending', error: null, inserted_at: now, updated_at: now },
    ],
  };
}

function retryDeadline(retryAfter: number, now: Date): string | null {
  const deadline = now.getTime() + Math.max(1, Math.ceil(retryAfter));
  if (!Number.isFinite(deadline) || Math.abs(deadline) > 8_640_000_000_000_000) return null;
  return channelTimestamp(new Date(deadline));
}

interface AttemptCompletion {
  repository: DeliveryRepository;
  delivery: Delivery;
  part: DeliveryPart;
  outcome: DeliveryOutcome;
  now: Date;
}

function normalizeOutcome(input: AttemptCompletion): {
  outcome: DeliveryOutcome;
  until: string | null;
} {
  const { outcome, delivery, now } = input;
  if (outcome.state === 'sent' && !outcome.messageKey) {
    return { outcome: { state: 'uncertain', error: 'invalid_receipt' }, until: null };
  }
  if (outcome.state !== 'rateLimited') return { outcome, until: null };
  if (delivery.purpose === 'lifecycle') {
    return { outcome: { state: 'rejected', error: 'reaction_rate_limited' }, until: null };
  }
  const until = retryDeadline(outcome.retryAfterMs, now);
  if (!until) return { outcome: { state: 'uncertain', error: 'invalid_retry_after' }, until: null };
  return { outcome, until };
}

function outcomeError(outcome: DeliveryOutcome): string | null {
  return outcome.state === 'uncertain' || outcome.state === 'rejected' ? outcome.error : null;
}

function completedPart(part: DeliveryPart, outcome: DeliveryOutcome, now: string): DeliveryPart {
  const state = outcome.state === 'rateLimited' ? 'rate_limited' : outcome.state;
  return {
    ...part,
    state: outcome.state === 'rateLimited' ? 'pending' : outcome.state,
    message_key: outcome.state === 'sent' ? outcome.messageKey : part.message_key,
    updated_at: now,
    history: part.history.map((attempt, index) =>
      index === part.history.length - 1
        ? { ...attempt, state, error: outcomeError(outcome), updated_at: now }
        : attempt,
    ),
  };
}

function extendCooldown(repository: DeliveryRepository, connectionId: number, until: string): void {
  const connection = repository.getConnection(connectionId);
  if (!connection) return;
  if (connection.next_attempt_at && channelTime(connection.next_attempt_at) >= channelTime(until))
    return;
  repository.updateConnection(connection.id, { next_attempt_at: until });
}

function completedState(delivery: Delivery, part: DeliveryPart, progress: number): string {
  // Cancellation cannot prove an already-started request had no remote effect.
  if (part.state === 'uncertain') return 'uncertain';
  if (delivery.state !== 'pending') return delivery.state;
  if (part.state === 'sent') return progress === delivery.parts.length ? 'sent' : 'pending';
  return part.state;
}

function persistCompletion(input: AttemptCompletion): void {
  const { repository, delivery, part, now } = input;
  const { outcome, until } = normalizeOutcome(input);
  const finished = completedPart(part, outcome, now.toISOString());
  const parts = delivery.parts.map((item) => (item.position === part.position ? finished : item));
  const progress = outcome.state === 'sent' ? part.position + 1 : delivery.current_part;
  repository.updateDelivery(delivery.id, {
    parts,
    current_part: progress,
    error: outcomeError(outcome),
    state: completedState(delivery, finished, progress),
  });
  if (until) extendCooldown(repository, delivery.connection_id, until);
}

function sameAttempt(current: DeliveryPart, attempted: DeliveryPart): boolean {
  return (
    current.state === 'sending' &&
    current.attempts === attempted.attempts &&
    current.history.at(-1)?.state === 'sending'
  );
}

export function finishAttempt(input: AttemptCompletion): void {
  const { repository, part } = input;
  repository.transaction(() => {
    const delivery = repository.getDelivery(input.delivery.id);
    const current = delivery?.parts[part.position];
    if (!delivery || !current || !sameAttempt(current, part)) return;
    persistCompletion({ ...input, delivery, part: current });
  });
}
