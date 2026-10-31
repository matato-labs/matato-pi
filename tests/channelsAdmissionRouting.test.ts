import { expect, it, vi } from 'vitest';

import { admissionFixture, deferred, nextTurn } from './channelsAdmissionFixtures.js';

it('waits for a durable conversation receipt before starting any session in that binding', async () => {
  const f = admissionFixture();
  const binding = f.binding({ guild_key: 'guild', thread_key: 'thread' });
  const event = f.event(binding, { conversation_start: true });
  const later = f.event(binding);

  await f.worker.flush();

  expect(f.sessions.create).not.toHaveBeenCalled();

  const conversation = f.conversation(binding);

  await f.worker.flush();

  expect(f.repository.getEvent(event.id)?.state).toBe('pending');

  f.repository.updateDelivery(conversation.id, { state: 'uncertain' });
  await f.worker.flush();

  expect(f.sessions.create).not.toHaveBeenCalled();

  f.repository.updateDelivery(conversation.id, { state: 'sent' });
  await f.worker.flush();

  expect(f.repository.getEvent(event.id)?.state).toBe('running');
  expect(f.repository.getEvent(later.id)?.state).toBe('running');
});

it('fails or cancels admission when the prerequisite conversation delivery cannot complete', async () => {
  const f = admissionFixture();
  const rejectedBinding = f.binding();
  const rejected = f.event(rejectedBinding, { conversation_start: true });

  f.conversation(rejectedBinding, 'rejected');

  const cancelledBinding = f.binding();
  const cancelled = f.event(cancelledBinding, { conversation_start: true });

  f.conversation(cancelledBinding, 'cancelled');
  await f.worker.flush();

  expect(f.repository.getEvent(rejected.id)?.state).toBe('failed');
  expect(f.repository.getEvent(cancelled.id)?.state).toBe('cancelled');
  expect(f.sessions.create).not.toHaveBeenCalled();
});

it('delegates media preparation and preserves per-binding ordering without blocking other bindings', async () => {
  const f = admissionFixture();
  const gate = deferred<void>();
  const binding = f.binding();
  const image = f.event(binding, { text: '', attachments: [{ id: 'file' }] });
  const text = f.event(binding);
  const independent = f.event(f.binding());

  f.dependencies.media = {
    prepare: vi.fn(async (id) => {
      f.repository.updateEvent(id, { state: 'preparing' });
      await gate.promise;
      f.repository.updateEvent(id, {
        state: 'pending',
        prepared_input: {
          message: 'Prepared',
          images: [{ type: 'image', data: 'encoded', mimeType: 'image/png' }],
        },
      });
    }),
  };
  await f.worker.tick();
  await nextTurn();

  expect(f.repository.getEvent(image.id)?.state).toBe('preparing');
  expect(f.repository.getEvent(text.id)?.state).toBe('pending');
  expect(f.repository.getEvent(independent.id)?.state).toBe('running');

  gate.resolve();
  await f.worker.flush();

  expect([...f.sources.keys()]).toEqual([
    `channel:${independent.id}`,
    `channel:${image.id}`,
    `channel:${text.id}`,
  ]);
  expect(f.sessions.submitTurn.mock.calls[1][1]).toMatchObject({
    message: 'Prepared',
    images: [{ type: 'image', data: 'encoded' }],
  });
});

it('stop bypasses a media reservation and late preparation cannot admit the cancelled event', async () => {
  const f = admissionFixture();
  const gate = deferred<void>();
  const binding = f.binding();
  const image = f.event(binding, { text: '', metadata: { attachments: [{ id: 'file' }] } });
  const cleanup = vi.fn(async () => {});

  f.dependencies.media = {
    cleanup,
    prepare: async (id) => {
      f.repository.updateEvent(id, { state: 'preparing' });
      await gate.promise;

      if (f.repository.getEvent(id)?.state === 'preparing')
        f.repository.updateEvent(id, { state: 'pending', prepared_input: { message: 'Prepared' } });
    },
  };
  await f.worker.tick();
  await nextTurn();

  const command = f.event(binding, { text: '/stop' });

  await f.worker.flush();

  expect(f.repository.getEvent(image.id)?.state).toBe('cancelled');
  expect(f.repository.getEvent(command.id)?.state).toBe('completed');

  gate.resolve();
  await nextTurn();

  expect(f.sessions.submitTurn).not.toHaveBeenCalled();
  expect(cleanup).toHaveBeenCalledWith(image.id);
});

it('reports media failure exactly once and never submits the unprepared text as a fallback', async () => {
  const f = admissionFixture();
  const event = f.event(f.binding(), { attachments: [{ id: 'file' }] });

  await f.worker.flush();
  await f.worker.flush();

  expect(f.repository.getEvent(event.id)?.state).toBe('failed');
  expect(f.repository.listDeliveries()).toHaveLength(1);
  expect(f.repository.listDeliveries()[0].source_key).toBe(`media-error:${event.id}`);
  expect(f.sessions.submitTurn).not.toHaveBeenCalled();
});

it('persists one direct channel reply alongside start and finish lifecycle reactions', async () => {
  const f = admissionFixture();
  const event = f.event(f.binding());

  await f.worker.flush();

  expect(f.reaction).not.toHaveBeenCalled();

  f.turns.set('turn1', { id: 'turn1', status: 'running', started_at: '2026-07-17T00:00:00Z' });
  await f.worker.flush();

  expect(f.reaction).toHaveBeenCalledWith(expect.objectContaining({ id: event.id }), 'start');

  f.turns.set('turn1', {
    id: 'turn1',
    status: 'completed',
    started_at: '2026-07-17T00:00:00Z',
    result: 'Channel answer',
  });
  await f.worker.flush();

  expect(f.repository.getEvent(event.id)?.state).toBe('completed');
  expect(f.reaction).toHaveBeenCalledWith(expect.objectContaining({ id: event.id }), 'success');
  expect(f.enqueue).toHaveBeenCalledWith(
    { key: 'turn:turn1', purpose: 'reply', expected_binding_epoch: event.binding_epoch },
    event.binding_id,
    'Channel answer',
  );

  await f.worker.flush();

  expect(f.repository.listDeliveries()).toHaveLength(1);
  expect(f.enqueue).toHaveBeenCalledTimes(1);
});

it('settles uncertain turns without redispatch and does not react to turns cancelled before starting', async () => {
  const f = admissionFixture();
  const first = f.event(f.binding());
  const second = f.event(f.binding());

  await f.worker.flush();
  f.turns.set('turn1', {
    id: 'turn1',
    status: 'uncertain',
    error: 'transport_lost',
    started_at: '2026-07-17',
  });
  f.turns.set('turn2', { id: 'turn2', status: 'cancelled' });
  await f.worker.flush();

  expect(f.repository.getEvent(first.id)?.state).toBe('uncertain');
  expect(f.repository.getEvent(second.id)?.state).toBe('cancelled');
  expect(f.reaction.mock.calls.some(([event]) => event.id === second.id)).toBe(false);

  f.turns.set('turn1', {
    id: 'turn1',
    status: 'failed',
    error: 'runtime_failed',
    started_at: '2026-07-17',
  });
  await f.worker.flush();

  expect(f.repository.getEvent(first.id)).toMatchObject({
    state: 'failed',
    error: 'runtime_failed',
  });
  expect(f.reaction).toHaveBeenCalledWith(expect.objectContaining({ id: first.id }), 'failure');
  expect(f.sessions.submitTurn).toHaveBeenCalledTimes(2);
  expect(f.enqueue).not.toHaveBeenCalled();
});

it('retries failed reaction persistence before durably recording the completed channel reply', async () => {
  const f = admissionFixture();
  const event = f.event(f.binding());

  await f.worker.flush();
  f.turns.set('turn1', {
    id: 'turn1',
    status: 'completed',
    started_at: '2026-07-17',
    result: 'private',
  });
  f.reaction.mockRejectedValueOnce(new Error('storage_unavailable'));
  await f.worker.flush();

  expect(f.repository.getEvent(event.id)?.state).toBe('running');

  await f.worker.flush();

  expect(f.repository.getEvent(event.id)?.state).toBe('completed');
  expect(f.enqueue).toHaveBeenCalledWith(
    expect.objectContaining({ key: 'turn:turn1', purpose: 'reply' }),
    event.binding_id,
    'private',
  );
});
