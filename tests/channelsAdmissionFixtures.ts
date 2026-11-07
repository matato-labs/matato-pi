import { onTestFinished, vi } from 'vitest';

import { storageFixture } from './storageFixtures.ts';
import { createChannelsRepository } from '../src/storage/channelsRepository.ts';
import { createAdmissionWorker } from '../src/channel/ingress/admission.ts';
import type { AdmissionDependencies } from '../src/channel/ingress/admission.ts';
import type {
  Binding,
  ChannelSessions,
  ChannelTurn,
  ChannelsRepository,
  NewRecord,
} from '../src/channel/types.ts';

import type { ChannelEvent, NormalizedEvent } from '../src/channel/eventTypes.ts';

import type { Delivery } from '../src/channel/delivery/records.ts';

/**
 * Creates a promise that the test resolves or rejects explicitly.
 * @returns The promise and its settlement callbacks.
 */
export function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });

  return { promise, resolve, reject };
}

function sessionFixture() {
  const turns = new Map<string, ChannelTurn>();
  const sources = new Map<string, string>();
  const sessions = {
    activeTurn: vi.fn<ChannelSessions['activeTurn']>(async () => null),
    create: vi.fn<ChannelSessions['create']>(async (input) => input.id),
    open: vi.fn<ChannelSessions['open']>(async () => {}),
    peerContext: vi.fn<ChannelSessions['peerContext']>(async () => null),
    submitTurn: vi.fn<ChannelSessions['submitTurn']>(async (id, input, source) => {
      const turn = { id: `turn${turns.size + 1}`, status: 'queued' };

      turns.set(turn.id, turn);
      sources.set(source.key, turn.id);

      return turn;
    }),
    getTurn: vi.fn<ChannelSessions['getTurn']>(async (id) => turns.get(id) ?? null),
    turnBySource: vi.fn<ChannelSessions['turnBySource']>(
      async (key) => turns.get(sources.get(key) ?? '') ?? null,
    ),
    stop: vi.fn<ChannelSessions['stop']>(async () => {}),
    delete: vi.fn<ChannelSessions['delete']>(async () => {}),
  };

  return { sessions, turns, sources };
}

function reset(repository: ChannelsRepository, id: number, epoch: number): Binding {
  const binding = repository.getBinding(id);

  if (binding?.state !== 'active' || binding.epoch !== epoch) throw new Error('stale_epoch');

  repository.updateBinding(id, { state: 'retired' });

  const { id: oldId, inserted_at: inserted, updated_at: updated, ...record } = binding;

  void oldId;
  void inserted;
  void updated;

  return repository.insertBinding({
    ...record,
    state: 'active',
    session_id: null,
    epoch: epoch + 1,
  });
}

function deliveries(repository: ChannelsRepository) {
  return vi.fn<AdmissionDependencies['enqueue']>(async (source, bindingId, text) => {
    const existing = repository
      .listDeliveries()
      .find((delivery) => delivery.source_key === source.key);

    if (existing) return existing;

    const binding = repository.getBinding(bindingId)!;

    if (binding.state !== 'active' || binding.epoch !== source.expected_binding_epoch)
      throw new Error('stale_epoch');

    return repository.insertDelivery({
      connection_id: binding.connection_id,
      binding_id: bindingId,
      source_key: source.key,
      purpose: source.purpose,
      connection_epoch: 1,
      binding_epoch: binding.epoch,
      destination: {},
      state: 'pending',
      operation: 'send',
      error: null,
      current_part: 0,
      parts: [
        {
          position: 0,
          text,
          payload: { text },
          state: 'pending',
          attempts: 0,
          message_key: null,
          history: [],
          inserted_at: null,
          updated_at: null,
        },
      ],
    });
  });
}

function createConnection(repository: ChannelsRepository) {
  return repository.insertConnection({
    provider: 'telegram',
    label: 'Test',
    secret_ref: 'test',
    bot_id: 'bot',
    credential_fingerprint: 'fingerprint',
    enabled: true,
    mode: 'polling',
    state: 'connected',
    last_error: null,
    epoch: 1,
    cursor: null,
    next_attempt_at: null,
    agent_id: null,
    allowed_sender_ids: ['7'],
    allowed_destination_ids: ['9'],
    config: {},
  });
}

function recordFixtures(repository: ChannelsRepository, connection: { id: number }) {
  let count = 0;

  function binding(changes: Partial<NewRecord<Binding>> = {}) {
    return repository.insertBinding({
      connection_id: connection.id,
      channel_key: '9',
      guild_key: '',
      thread_key: '',
      scope_key: `actor${++count}`,
      session_id: null,
      state: 'active',
      epoch: 1,
      ...changes,
    });
  }

  function event(
    binding: Binding,
    payload: Partial<NormalizedEvent> = {},
    changes: Partial<NewRecord<ChannelEvent>> = {},
  ) {
    const eventKey = `event${++count}`;

    return repository.insertEvent({
      connection_id: connection.id,
      binding_id: binding.id,
      event_key: eventKey,
      connection_epoch: 1,
      binding_epoch: binding.epoch,
      payload: {
        event_key: eventKey,
        kind: 'message',
        actor_key: '7',
        channel_key: '9',
        text: 'Hello',
        external_message_key: eventKey,
        ...payload,
      },
      prepared_input: null,
      media_artifacts: {},
      state: 'pending',
      turn_id: null,
      admission_session_id: null,
      interaction_ack_state: null,
      error: null,
      ...changes,
    });
  }

  function conversation(binding: Binding, state = 'pending'): Delivery {
    return repository.insertDelivery({
      connection_id: connection.id,
      binding_id: binding.id,
      source_key: `conversation:${binding.id}`,
      purpose: 'conversation',
      connection_epoch: 1,
      binding_epoch: binding.epoch,
      destination: {},
      state,
      operation: 'create_thread',
      error: null,
      parts: [],
      current_part: 0,
    });
  }

  return { binding, event, conversation };
}

/**
 * Creates an admission worker with isolated storage and mock sessions.
 * @returns The worker, record builders, and controls with automatic cleanup.
 */
export function admissionFixture() {
  const database = storageFixture();
  const repository = createChannelsRepository(database);
  const connection = createConnection(repository);
  const { sessions, turns, sources } = sessionFixture();
  const authorize = vi.fn<AdmissionDependencies['authorize']>(async () => true);
  const reaction = vi.fn<AdmissionDependencies['reaction']>(async () => {});
  const resetBinding = vi.fn((id: number, epoch: number) => reset(repository, id, epoch));
  const enqueue = deliveries(repository);
  const dependencies: AdmissionDependencies = {
    repository,
    sessions,
    authorize,
    reaction,
    resetBinding,
    enqueue,
  };
  const worker = createAdmissionWorker(dependencies);

  onTestFinished(async () => {
    await worker.stop();
  });

  return {
    repository,
    connection,
    ...recordFixtures(repository, connection),
    sessions,
    turns,
    sources,
    dependencies,
    authorize,
    reaction,
    resetBinding,
    enqueue,
    worker,
  };
}

/**
 * Waits for the next immediate callback to flush asynchronous worker activity.
 * @returns A promise that resolves on the next event-loop iteration.
 */
export const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
