import { afterEach, expect, test, vi } from 'vitest';

import { fixture, heldSend } from './channelsDeliveryFixtures.js';

afterEach(() => vi.useRealTimers());

test('scoped cancellation still drains a transport after its send timeout released the worker', async () => {
  vi.useFakeTimers();
  const f = fixture();
  const held = heldSend();

  f.send.mockReturnValue(held.result);
  const sending = f.worker.tick();

  await vi.advanceTimersByTimeAsync(16_000);
  await sending;
  expect(f.repository.getDelivery(1)?.state).toBe('uncertain');
  expect(f.send.mock.calls[0]?.[2].aborted).toBe(true);
  let completed = false;
  const draining = f.worker.cancel([1]).then(() => {
    completed = true;
  });

  await vi.advanceTimersByTimeAsync(1);
  expect(completed).toBe(false);
  held.release({ state: 'sent', messageKey: 'late' });
  await draining;
  expect(f.repository.getDelivery(1)?.parts[0]?.message_key).toBeNull();
  expect(f.send).toHaveBeenCalledTimes(1);
});

test('scoped cancellation before dispatch prevents the related transport from starting', async () => {
  const f = fixture();
  const sending = f.worker.tick();

  f.repository.updateDelivery(1, { state: 'cancelled' });
  await f.worker.cancel([1]);
  await sending;
  expect(f.send).not.toHaveBeenCalled();
  expect(f.repository.getDelivery(1)?.state).toBe('cancelled');
});
