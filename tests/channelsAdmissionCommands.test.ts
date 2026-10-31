import { expect, it, vi } from 'vitest';

import { channelCommand, isControlCommand } from '../src/channel/ingress/admission.js';
import { admissionFixture, deferred, nextTurn } from './channelsAdmissionFixtures.js';

it('recognizes only exact command names and replies without creating sessions', async () => {
  const f = admissionFixture();
  const help = f.event(f.binding(), { kind: 'interaction', text: ' /help ' });
  const status = f.event(f.binding(), { text: '/status' });

  expect(channelCommand('/helpful')).toBeNull();
  expect(isControlCommand(' /stop extra ')).toBe(true);

  await f.worker.flush();

  expect(f.repository.getEvent(help.id)?.state).toBe('completed');
  expect(f.repository.getEvent(status.id)?.state).toBe('completed');
  expect(f.repository.listDeliveries().map((delivery) => delivery.purpose)).toEqual([
    'information',
    'information',
  ]);
  expect(f.sessions.create).not.toHaveBeenCalled();
  expect(f.sessions.submitTurn).not.toHaveBeenCalled();
});

it('invalid control arguments do not cancel pending messages or stop the runtime', async () => {
  const f = admissionFixture();
  const binding = f.binding({ session_id: 'history' });
  const ordinary = f.event(binding);
  const command = f.event(binding, { text: '/stop now' });

  await f.worker.flush();

  expect(f.repository.getEvent(command.id)?.state).toBe('completed');
  expect(f.repository.getEvent(ordinary.id)?.state).toBe('running');
  expect(f.repository.listDeliveries()[0].parts[0].text).toBe(
    'This command does not accept arguments.',
  );
  expect(f.sessions.stop).not.toHaveBeenCalled();
});

it('stop bypasses held orphan startup, cancels earlier admissions, and lets later text proceed', async () => {
  const f = admissionFixture();
  const gate = deferred<void>();
  const binding = f.binding();
  const opening = f.event(binding);
  const pending = f.event(binding);

  f.sessions.open.mockReturnValueOnce(gate.promise);
  await f.worker.tick();
  await nextTurn();

  const orphan = f.repository.getEvent(opening.id)?.admission_session_id;
  const command = f.event(binding, { text: '/stop' });
  const later = f.event(binding);

  await f.worker.flush();

  expect(f.repository.getEvent(command.id)?.state).toBe('completed');
  expect(f.repository.getEvent(opening.id)?.state).toBe('cancelled');
  expect(f.repository.getEvent(pending.id)?.state).toBe('cancelled');
  expect(f.repository.getEvent(later.id)?.state).toBe('running');

  gate.resolve();
  await nextTurn();

  expect(f.sources.has(`channel:${opening.id}`)).toBe(false);
  expect(f.sessions.delete).toHaveBeenCalledWith(orphan);
  expect(f.sessions.delete).not.toHaveBeenCalledWith(
    f.repository.getBinding(binding.id)?.session_id,
  );
});

it('reset stops the runtime, verifies shutdown, and replaces the binding without deleting history', async () => {
  const f = admissionFixture();
  const binding = f.binding({ session_id: 'history' });
  const command = f.event(binding, { text: '/reset' });

  await f.worker.flush();

  expect(f.sessions.stop).toHaveBeenCalledWith('history');
  expect(f.sessions.peerContext).toHaveBeenCalledWith('history');
  expect(f.resetBinding).toHaveBeenCalledWith(binding.id, binding.epoch);
  expect(f.repository.getBinding(binding.id)).toMatchObject({
    state: 'retired',
    session_id: 'history',
  });

  const replacement = f.repository.listBindings().find((item) => item.state === 'active')!;

  expect(replacement).toMatchObject({ epoch: 2, session_id: null });
  expect(f.repository.getEvent(command.id)?.state).toBe('completed');
  expect(f.repository.listDeliveries()[0]).toMatchObject({
    binding_id: replacement.id,
    binding_epoch: 2,
  });
  expect(f.sessions.delete).not.toHaveBeenCalled();
});

it('does not acknowledge stop or reset when the runtime still reports a live context', async () => {
  const f = admissionFixture();
  const binding = f.binding({ session_id: 'history' });
  const command = f.event(binding, { text: '/new' });

  f.sessions.peerContext.mockResolvedValue({
    session_id: 'history',
    agent_id: null,
    generation: 'live',
  });
  await f.worker.flush();

  expect(f.repository.getEvent(command.id)).toMatchObject({
    state: 'failed',
    error: 'runtime_stop_not_confirmed',
  });
  expect(f.resetBinding).not.toHaveBeenCalled();
  expect(f.enqueue).not.toHaveBeenCalled();
  expect(f.repository.getBinding(binding.id)?.state).toBe('active');
});

it('waits for an already issued submit before confirming runtime stop', async () => {
  const f = admissionFixture();
  const gate = deferred<{ id: string; status: string }>();
  const binding = f.binding({ session_id: 'history' });
  const first = f.event(binding);

  f.sessions.submitTurn.mockReturnValueOnce(gate.promise);
  await f.worker.tick();
  await nextTurn();

  const command = f.event(binding, { text: '/stop' });

  await f.worker.tick();
  await nextTurn();

  expect(f.repository.getEvent(first.id)?.state).toBe('cancelled');
  expect(f.sessions.stop).not.toHaveBeenCalled();
  expect(f.repository.getEvent(command.id)?.state).toBe('admitting');

  gate.resolve({ id: 'late', status: 'queued' });
  await f.worker.flush();

  expect(f.sessions.stop).toHaveBeenCalledWith('history');
  expect(f.repository.getEvent(command.id)?.state).toBe('completed');
  expect(f.repository.getEvent(first.id)?.state).toBe('cancelled');
});

it('never claims stop succeeded when a bound open cannot settle within its deadline', async () => {
  vi.useFakeTimers();

  try {
    const f = admissionFixture();
    const gate = deferred<void>();
    const binding = f.binding({ session_id: 'history' });

    f.event(binding);
    f.sessions.open.mockReturnValueOnce(gate.promise);
    await f.worker.tick();
    await vi.advanceTimersByTimeAsync(0);

    const command = f.event(binding, { text: '/stop' });

    await f.worker.tick();
    await vi.advanceTimersByTimeAsync(40_000);

    expect(f.repository.getEvent(command.id)?.state).toBe('uncertain');
    expect(f.enqueue).not.toHaveBeenCalled();

    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);

    expect(f.sessions.submitTurn).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('recovers a durable command reply without rerunning the command after binding replacement', async () => {
  const f = admissionFixture();
  const binding = f.binding({ session_id: 'history' });
  const command = f.event(binding, { text: '/reset' }, { state: 'admitting' });
  const replacement = f.resetBinding(binding.id, binding.epoch);

  await f.enqueue(
    {
      key: `command:${command.id}`,
      purpose: 'information',
      expected_binding_epoch: replacement.epoch,
    },
    replacement.id,
    'Reset',
  );
  f.resetBinding.mockClear();
  await f.worker.recover();

  expect(f.repository.getEvent(command.id)?.state).toBe('completed');
  expect(f.resetBinding).not.toHaveBeenCalled();
  expect(f.sessions.stop).not.toHaveBeenCalled();
  expect(f.sessions.submitTurn).not.toHaveBeenCalled();
});
