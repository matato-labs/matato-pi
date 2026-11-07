import { channelTime, channelTimestamp } from '../time.ts';

import type { Connection } from '../connectionTypes.ts';

import type { Delivery, DeliveryPart } from './records.ts';

import type { DeliveryOutcome, DeliveryRepository } from './types.ts';

/**
 * Builds the physical destination identity used for delivery ordering.
 * @param delivery - Delivery whose route is being compared.
 * @param repository - Connection lookup used to select provider routing rules.
 * @returns Stable serialized destination identity.
 */
export function physicalDestination(delivery: Delivery, repository: DeliveryRepository): string {
  const provider = repository.getConnection(delivery.connection_id)?.provider;
  const route = delivery.destination;

  if (provider === 'discord')
    return JSON.stringify([provider, route.thread_key || route.channel_key]);
  if (provider === 'telegram')
    return JSON.stringify([provider, route.channel_key, route.thread_key || '']);

  return JSON.stringify([delivery.connection_id, route.physical_key || route]);
}

/**
 * Checks whether older work blocks this delivery's destination lane.
 * @param delivery - Candidate delivery.
 * @param repository - Delivery and connection storage.
 * @returns Whether an older message or same-lane reaction must finish first.
 */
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

/**
 * Checks pinned connection and binding generations or explicit route authority.
 * @param delivery - Delivery with immutable destination authority.
 * @param repository - Connection and binding storage.
 * @returns Owning connection, or undefined for a disabled, stale or revoked route.
 */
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

/**
 * Checks supported delivery purposes and provider-specific operations.
 * @param delivery - Candidate purpose and operation.
 * @param connection - Provider connection.
 * @returns Whether the delivery engine may dispatch the operation.
 */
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

/**
 * Transactionally marks interrupted non-conversation attempts uncertain.
 * @param repository - Durable delivery storage.
 * @param now - Recovery timestamp written to changed attempts and parts.
 * @throws {Error} If recovery persistence fails.
 */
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

/**
 * Selects the next pending part and persists terminal or cursor corrections.
 * @param delivery - Current durable delivery snapshot.
 * @param repository - Storage for completion, rejection or cursor updates.
 * @returns Dispatchable next part, or undefined when blocked or advanced.
 */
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

/**
 * Builds a sending part with one appended durable attempt.
 * @param part - Pending part to claim.
 * @param now - Timestamp for the new attempt and part update.
 * @returns Sending part; the caller must persist it before transport.
 */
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

/**
 * Settles only the still-current sending attempt in one transaction.
 * @param input - Storage, claimed delivery and part, outcome and completion time.
 * @throws {Error} If completion persistence fails.
 */
export function finishAttempt(input: AttemptCompletion): void {
  const { repository, part } = input;

  repository.transaction(() => {
    const delivery = repository.getDelivery(input.delivery.id);
    const current = delivery?.parts[part.position];

    if (!delivery || !current || !sameAttempt(current, part)) return;
    persistCompletion({ ...input, delivery, part: current });
  });
}
