import { expect, it, vi } from 'vitest';

import { admissionFixture, deferred, nextTurn } from './channelsAdmissionFixtures.ts';

it('does not starve later bindings behind four unresolved conversation prerequisites', async () => {
  const f = admissionFixture();

  Array.from({ length: 4 }, () => f.event(f.binding(), { conversation_start: true }));

  const ready = f.event(f.binding());

  await f.worker.flush();

  expect(f.repository.getEvent(ready.id)?.state).toBe('running');
  expect(f.sessions.submitTurn).toHaveBeenCalledTimes(1);
});

it('observes terminal turns beyond the first four long-running turns', async () => {
  const f = admissionFixture();
  const events = Array.from({ length: 6 }, () => f.event(f.binding()));

  await f.worker.flush();

  const last = f.repository.getEvent(events[5].id)!;

  f.turns.set(last.turn_id!, { id: last.turn_id!, status: 'completed', result: 'private' });
  await f.worker.flush();

  expect(f.repository.getEvent(last.id)?.state).toBe('completed');
  expect(f.enqueue).toHaveBeenCalledWith(
    expect.objectContaining({ key: `turn:${last.turn_id}`, purpose: 'reply' }),
    last.binding_id,
    'private',
  );
});

it('recovery cleanup cannot block forever on an unavailable runtime', async () => {
  vi.useFakeTimers();

  try {
    const f = admissionFixture();
    const gate = deferred<void>();

    f.event(f.binding(), {}, { state: 'cancelled', admission_session_id: 'orphan' });
    f.sessions.delete.mockReturnValue(gate.promise);

    const recovering = f.worker.recover();

    await vi.advanceTimersByTimeAsync(40_000);
    await recovering;
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);

    expect(f.sessions.delete).toHaveBeenCalledWith('orphan');
  } finally {
    vi.useRealTimers();
  }
});

it('adopts a recovered reserved session before orphan cleanup when its source already exists', async () => {
  const f = admissionFixture();
  const binding = f.binding();
  const event = f.event(
    binding,
    {},
    { state: 'admitting', admission_session_id: 'reservedSession' },
  );

  f.sources.set(`channel:${event.id}`, 'reservedTurn');
  f.turns.set('reservedTurn', { id: 'reservedTurn', status: 'queued' });
  await f.worker.recover();

  expect(f.repository.getBinding(binding.id)?.session_id).toBe('reservedSession');
  expect(f.repository.getEvent(event.id)).toMatchObject({
    state: 'running',
    turn_id: 'reservedTurn',
  });
  expect(f.sessions.delete).not.toHaveBeenCalled();
});

it('a slow authorization check cannot resurrect a route revoked while it was pending', async () => {
  const f = admissionFixture();
  const gate = deferred<boolean>();
  const event = f.event(f.binding());

  f.authorize.mockReturnValueOnce(gate.promise);
  await f.worker.tick();
  f.repository.updateConnection(f.connection.id, { epoch: 2 });
  gate.resolve(true);
  await f.worker.flush();

  expect(f.repository.getEvent(event.id)?.state).toBe('cancelled');
  expect(f.sessions.create).not.toHaveBeenCalled();
});

it('a submit timeout never redispatches and can link a late durable source', async () => {
  vi.useFakeTimers();

  try {
    const f = admissionFixture();
    const gate = deferred<{ id: string; status: string }>();
    const event = f.event(f.binding());

    f.sessions.submitTurn.mockReturnValueOnce(gate.promise);
    await f.worker.tick();
    await vi.advanceTimersByTimeAsync(40_000);

    expect(f.repository.getEvent(event.id)?.state).toBe('uncertain');

    f.turns.set('lateTurn', { id: 'lateTurn', status: 'queued' });
    f.sources.set(`channel:${event.id}`, 'lateTurn');
    gate.resolve({ id: 'lateTurn', status: 'queued' });
    await vi.advanceTimersByTimeAsync(0);
    await f.worker.flush();

    expect(f.repository.getEvent(event.id)).toMatchObject({
      state: 'running',
      turn_id: 'lateTurn',
    });
    expect(f.sessions.submitTurn).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('does not resurrect an event cancelled between authorization and the action microtask', async () => {
  const f = admissionFixture();
  const event = f.event(f.binding());

  f.authorize.mockImplementationOnce(async () => {
    queueMicrotask(() =>
      queueMicrotask(() => f.repository.updateEvent(event.id, { state: 'cancelled' })),
    );

    return true;
  });
  await f.worker.flush();

  expect(f.repository.getEvent(event.id)?.state).toBe('cancelled');
  expect(f.sessions.create).not.toHaveBeenCalled();
  expect(f.sessions.submitTurn).not.toHaveBeenCalled();
});

it('can recover and resume the same worker while fencing startup left over from its previous run', async () => {
  const f = admissionFixture();
  const gate = deferred<string>();
  const old = f.event(f.binding());

  f.sessions.create.mockReturnValueOnce(gate.promise);
  await f.worker.tick();
  await nextTurn();
  await f.worker.stop();

  expect(f.repository.getEvent(old.id)?.state).toBe('uncertain');

  const fresh = f.event(f.binding());

  await f.worker.recover();
  await f.worker.flush();

  expect(f.repository.getEvent(fresh.id)?.state).toBe('running');

  gate.resolve('latePreviousRun');
  await nextTurn();

  expect(f.repository.getEvent(old.id)?.state).toBe('uncertain');
  expect(f.sessions.delete).toHaveBeenCalledWith('latePreviousRun');
  expect([...f.sources.keys()]).toEqual([`channel:${fresh.id}`]);
  expect(f.sessions.create).toHaveBeenCalledTimes(2);
});

it('credential revocation during startup deletes the orphan but keeps the event cancelled', async () => {
  const f = admissionFixture();
  const gate = deferred<void>();
  const event = f.event(f.binding());

  f.sessions.open.mockReturnValueOnce(gate.promise);
  await f.worker.tick();
  await nextTurn();
  f.authorize.mockResolvedValue(false);
  gate.resolve();
  await f.worker.flush();

  expect(f.repository.getEvent(event.id)?.state).toBe('cancelled');
  expect(f.sessions.delete).toHaveBeenCalledWith(
    f.repository.getEvent(event.id)?.admission_session_id,
  );
  expect(f.sessions.submitTurn).not.toHaveBeenCalled();
});
