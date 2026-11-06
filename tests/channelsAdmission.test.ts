import { expect, it, vi } from 'vitest';

import { createAdmissionWorker } from '../src/channel/ingress/admission.js';
import { admissionFixture, deferred, nextTurn } from './channelsAdmissionFixtures.js';

it('persists the requested and alternate session IDs before creation and readiness', async () => {
  const f = admissionFixture();
  const binding = f.binding();
  const event = f.event(binding);

  f.sessions.create.mockImplementation(async (input) => {
    expect(f.repository.getEvent(event.id)).toMatchObject({
      state: 'admitting',
      admission_session_id: input.id,
    });
    expect(input).toMatchObject({ source: 'channel', agent_id: null });

    return 'alternate';
  });
  f.sessions.open.mockImplementation(async (id) => {
    expect(id).toBe('alternate');
    expect(f.repository.getEvent(event.id)?.admission_session_id).toBe(id);
    expect(f.repository.getBinding(binding.id)?.session_id).toBeNull();
  });
  await f.worker.flush();

  expect(f.repository.getEvent(event.id)).toMatchObject({
    state: 'running',
    turn_id: 'turn1',
    prepared_input: null,
  });
  expect(f.repository.getBinding(binding.id)?.session_id).toBe('alternate');
  expect(f.sessions.submitTurn).toHaveBeenCalledWith(
    'alternate',
    {
      message: 'Hello',
      channelContext: {
        platform: 'telegram',
        actorId: '7',
        actorType: 'unknown',
        audience: 'unknown',
        channelId: '9',
      },
    },
    { key: `channel:${event.id}`, kind: 'channel' },
  );
});

it('serializes startup per binding but not execution or other bindings', async () => {
  const f = admissionFixture();
  const gate = deferred<void>();
  const entered = deferred<void>();
  const binding = f.binding();
  const first = f.event(binding);
  const second = f.event(binding);
  const independent = f.event(f.binding());

  f.sessions.open.mockImplementationOnce(async () => {
    entered.resolve();
    await gate.promise;
  });
  await f.worker.tick();
  await entered.promise;
  await nextTurn();

  expect(f.repository.getEvent(first.id)?.state).toBe('admitting');
  expect(f.repository.getEvent(second.id)?.state).toBe('pending');
  expect(f.repository.getEvent(independent.id)?.state).toBe('running');

  gate.resolve();
  await f.worker.flush();

  expect(f.repository.getEvent(second.id)?.state).toBe('running');
  expect(f.sessions.create).toHaveBeenCalledTimes(2);
  expect([...f.sources.keys()]).toEqual([
    `channel:${independent.id}`,
    `channel:${first.id}`,
    `channel:${second.id}`,
  ]);
});

it('limits concurrent admissions to four even with overlapping ticks', async () => {
  const f = admissionFixture();
  const gate = deferred<void>();

  f.sessions.open.mockImplementation(() => gate.promise);

  const events = Array.from({ length: 6 }, () => f.event(f.binding()));

  await Promise.all([f.worker.tick(), f.worker.tick(), f.worker.tick()]);
  await nextTurn();

  expect(f.sessions.open).toHaveBeenCalledTimes(4);
  expect(f.repository.getEvent(events[4].id)?.state).toBe('pending');

  gate.resolve();
  await f.worker.flush();

  expect(f.sessions.submitTurn).toHaveBeenCalledTimes(6);
});

it('recovers reserved sources once, fences ambiguity, and deletes only orphan sessions', async () => {
  const f = admissionFixture();
  const binding = f.binding({ session_id: 'history' });
  const linked = f.event(binding, {}, { state: 'admitting', admission_session_id: 'history' });
  const ambiguousBinding = f.binding();
  const ambiguous = f.event(
    ambiguousBinding,
    {},
    { state: 'admitting', admission_session_id: 'orphan' },
  );
  const blocked = f.event(ambiguousBinding);

  f.turns.set('reserved', { id: 'reserved', status: 'queued' });
  f.sources.set(`channel:${linked.id}`, 'reserved');
  await f.worker.recover();
  await f.worker.flush();

  expect(f.repository.getEvent(linked.id)).toMatchObject({ state: 'running', turn_id: 'reserved' });
  expect(f.repository.getEvent(ambiguous.id)).toMatchObject({ state: 'uncertain', turn_id: null });
  expect(f.repository.getEvent(blocked.id)?.state).toBe('pending');
  expect(f.sessions.submitTurn).not.toHaveBeenCalled();
  expect(f.sessions.delete).toHaveBeenCalledWith('orphan');
  expect(f.sessions.delete).not.toHaveBeenCalledWith('history');
});

it('source lookup failure after submit stays uncertain and can later reconcile without redispatch', async () => {
  const f = admissionFixture();
  const event = f.event(f.binding());

  f.sessions.submitTurn.mockImplementationOnce(async () => {
    throw new Error('transport_lost');
  });
  f.sessions.turnBySource.mockRejectedValue(new Error('runtime_unavailable'));
  await f.worker.flush();

  expect(f.repository.getEvent(event.id)?.state).toBe('uncertain');

  f.sessions.turnBySource.mockResolvedValue({ id: 'accepted', status: 'queued' });
  await f.worker.flush();

  expect(f.repository.getEvent(event.id)).toMatchObject({ state: 'running', turn_id: 'accepted' });
  expect(f.sessions.submitTurn).toHaveBeenCalledTimes(1);
});

it('times out after 40 seconds and cleans up a late alternate session without dispatching', async () => {
  vi.useFakeTimers();

  try {
    const f = admissionFixture();
    const gate = deferred<string>();
    const event = f.event(f.binding());

    f.sessions.create.mockReturnValueOnce(gate.promise);
    await f.worker.tick();
    await vi.advanceTimersByTimeAsync(0);

    expect(f.repository.getEvent(event.id)?.state).toBe('admitting');

    await vi.advanceTimersByTimeAsync(40_000);

    expect(f.repository.getEvent(event.id)?.state).toBe('uncertain');

    gate.resolve('lateAlternate');
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.flush();

    expect(f.repository.getEvent(event.id)?.admission_session_id).toBe('lateAlternate');
    expect(f.sessions.delete).toHaveBeenCalledWith('lateAlternate');
    expect(f.sessions.open).not.toHaveBeenCalled();
    expect(f.sessions.submitTurn).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('fences credential or binding revocation across a held startup and preserves retired history', async () => {
  const f = admissionFixture();
  const gate = deferred<void>();
  const binding = f.binding();
  const event = f.event(binding);

  f.sessions.open.mockReturnValueOnce(gate.promise);
  await f.worker.tick();
  await nextTurn();

  const reserved = f.repository.getEvent(event.id)?.admission_session_id;

  f.repository.updateBinding(binding.id, { state: 'retired' });
  gate.resolve();
  await f.worker.flush();

  expect(f.repository.getEvent(event.id)?.state).toBe('cancelled');
  expect(f.sessions.submitTurn).not.toHaveBeenCalled();
  expect(f.sessions.delete).toHaveBeenCalledWith(reserved);

  const history = f.binding({ state: 'retired', session_id: 'keptHistory' });

  f.event(history, {}, { state: 'cancelled', admission_session_id: 'keptHistory' });
  await f.worker.recover();

  expect(f.sessions.delete).not.toHaveBeenCalledWith('keptHistory');
});

it('worker shutdown fences late startup and a replacement worker never replays it', async () => {
  const f = admissionFixture();
  const gate = deferred<void>();
  const event = f.event(f.binding());

  f.sessions.open.mockReturnValueOnce(gate.promise);
  await f.worker.tick();
  await nextTurn();
  await f.worker.stop();

  expect(f.repository.getEvent(event.id)?.state).toBe('uncertain');

  gate.resolve();
  await nextTurn();

  const replacement = createAdmissionWorker(f.dependencies);

  await replacement.recover();
  await replacement.flush();
  await replacement.stop();

  expect(f.sessions.submitTurn).not.toHaveBeenCalled();
  expect(f.sessions.create).toHaveBeenCalledTimes(1);
});

it('rejects unsupported and empty inputs and uses durable ingress decisions for pending text', async () => {
  const f = admissionFixture();
  const unsupported = f.event(f.binding(), { kind: 'edit' });
  const empty = f.event(f.binding(), { text: '   ' });
  const accepted = f.event(f.binding());

  f.repository.updateConnection(f.connection.id, {
    allowed_sender_ids: [],
    allowed_destination_ids: [],
  });
  await f.worker.flush();

  expect(f.repository.getEvent(unsupported.id)?.state).toBe('rejected');
  expect(f.repository.getEvent(empty.id)?.state).toBe('rejected');
  expect(f.repository.getEvent(accepted.id)?.state).toBe('running');

  const denied = f.event(f.binding());

  f.authorize.mockResolvedValue(false);
  await f.worker.flush();

  expect(f.repository.getEvent(denied.id)?.state).toBe('cancelled');
});
