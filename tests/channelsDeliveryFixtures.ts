import { vi } from 'vitest';

import type { Binding } from '../src/channel/types.ts';

import type { Connection } from '../src/channel/connectionTypes.ts';

import type { Delivery, DeliveryPart } from '../src/channel/delivery/records.ts';
import { createDeliveryWorker } from '../src/channel/delivery/index.ts';
import type {
  DeliveryOutcome,
  DeliveryRepository,
  DeliveryWorkerDependencies,
} from '../src/channel/delivery/types.ts';

export const timestamp = '2026-07-17T00:00:00.000Z';

/**
 * Builds a connected Discord connection.
 * @param changes - Fields that replace the defaults.
 * @returns The connection record.
 */
export function connection(changes: Partial<Connection> = {}): Connection {
  return {
    id: 1,
    provider: 'discord',
    label: 'Fixture',
    secret_ref: 'fixture',
    bot_id: 'bot',
    credential_fingerprint: 'fingerprint',
    enabled: true,
    mode: 'gateway',
    state: 'connected',
    last_error: null,
    epoch: 1,
    cursor: null,
    next_attempt_at: null,
    agent_id: null,
    allowed_sender_ids: ['actor'],
    allowed_destination_ids: [],
    config: {},
    inserted_at: timestamp,
    updated_at: timestamp,
    ...changes,
  };
}

/**
 * Builds an active channel binding.
 * @param changes - Fields that replace the defaults.
 * @returns The binding record.
 */
export function binding(changes: Partial<Binding> = {}): Binding {
  return {
    id: 1,
    connection_id: 1,
    channel_key: 'channel',
    guild_key: '',
    thread_key: '',
    scope_key: 'actor',
    session_id: null,
    state: 'active',
    epoch: 1,
    inserted_at: timestamp,
    updated_at: timestamp,
    ...changes,
  };
}

/**
 * Builds a pending delivery part.
 * @param changes - Fields that replace the defaults.
 * @returns The delivery part.
 */
export function part(changes: Partial<DeliveryPart> = {}): DeliveryPart {
  return {
    position: 0,
    text: 'Hello',
    payload: { text: 'Hello' },
    state: 'pending',
    attempts: 0,
    message_key: null,
    history: [],
    inserted_at: timestamp,
    updated_at: timestamp,
    ...changes,
  };
}

/**
 * Builds a pending explicit delivery.
 * @param changes - Fields that replace the defaults.
 * @returns The delivery record.
 */
export function delivery(changes: Partial<Delivery> = {}): Delivery {
  return {
    id: 1,
    connection_id: 1,
    binding_id: 1,
    source_key: 'explicit:1',
    purpose: 'explicit',
    connection_epoch: 1,
    binding_epoch: 1,
    destination: { channel_key: 'channel', guild_key: '', thread_key: '' },
    state: 'pending',
    operation: 'send',
    error: null,
    parts: [part()],
    current_part: 0,
    inserted_at: timestamp,
    updated_at: timestamp,
    ...changes,
  };
}

/**
 * Creates a delivery worker with an isolated in-memory repository.
 * @param options - Initial deliveries, connections, and bindings.
 * @returns The worker, repository, clock, and provider mocks.
 */
export function fixture(
  options: {
    deliveries?: Array<Delivery>;
    connections?: Array<Connection>;
    bindings?: Array<Binding>;
  } = {},
) {
  let records = {
    deliveries: new Map((options.deliveries ?? [delivery()]).map((item) => [item.id, item])),
    connections: new Map((options.connections ?? [connection()]).map((item) => [item.id, item])),
    bindings: new Map((options.bindings ?? [binding()]).map((item) => [item.id, item])),
  };
  const repository: DeliveryRepository = {
    transaction(operation) {
      const before = structuredClone(records);

      try {
        return operation();
      } catch (error) {
        records = before;

        throw error;
      }
    },
    listDeliveries: (states) =>
      structuredClone(
        [...records.deliveries.values()].filter((item) => !states || states.includes(item.state)),
      ),
    getDelivery: (id) => structuredClone(records.deliveries.get(id)),
    updateDelivery(id, changes) {
      const current = records.deliveries.get(id);

      if (!current) throw new Error('missing_delivery');

      const saved = { ...current, ...structuredClone(changes) };

      records.deliveries.set(id, saved);

      return structuredClone(saved);
    },
    getConnection: (id) => structuredClone(records.connections.get(id)),
    updateConnection(id, changes) {
      const current = records.connections.get(id);

      if (!current) throw new Error('missing_connection');

      const saved = { ...current, ...structuredClone(changes) };

      records.connections.set(id, saved);

      return structuredClone(saved);
    },
    getBinding: (id) => structuredClone(records.bindings.get(id)),
    listBindings: (id) =>
      structuredClone(
        [...records.bindings.values()].filter(
          (item) => id === undefined || item.connection_id === id,
        ),
      ),
  };
  const clock = { time: Date.parse(timestamp) };
  const send = vi
    .fn<DeliveryWorkerDependencies['send']>()
    .mockResolvedValue({ state: 'sent', messageKey: 'receipt' });
  const authorize = vi.fn<DeliveryWorkerDependencies['authorize']>().mockReturnValue('authorized');
  const onError = vi.fn<NonNullable<DeliveryWorkerDependencies['onError']>>();
  const dependencies = { repository, send, authorize, onError, now: () => new Date(clock.time) };

  return {
    repository,
    send,
    authorize,
    onError,
    clock,
    dependencies,
    worker: createDeliveryWorker(dependencies),
  };
}

/**
 * Creates a provider result that the test releases explicitly.
 * @returns The result promise and its completion callback.
 */
export function heldSend() {
  let release: (outcome: DeliveryOutcome) => void = () => {};
  const result = new Promise<DeliveryOutcome>((resolve) => {
    release = resolve;
  });

  return { result, release };
}
