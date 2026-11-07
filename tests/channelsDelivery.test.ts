import { expect, test, vi } from 'vitest';

import { createDeliveryWorker } from '../src/channel/delivery/index.ts';
import { channelTimestamp } from '../src/channel/time.ts';
import {
  binding,
  connection,
  delivery,
  fixture,
  heldSend,
  part,
  timestamp,
} from './channelsDeliveryFixtures.ts';

test('persists each multipart attempt before transport and resumes only unsent parts after restart', async () => {
  const first = part({ text: 'first', payload: { text: 'first' } });
  const second = part({ position: 1, text: 'second', payload: { text: 'second' } });
  const setup = fixture({ deliveries: [delivery({ parts: [first, second] })] });

  setup.send.mockImplementation(async (outbound, payload) => {
    const saved = setup.repository.getDelivery(outbound.id)!;

    expect(saved.parts[payload.position]).toMatchObject({
      state: 'sending',
      attempts: 1,
      history: [{ state: 'sending', inserted_at: new Date(setup.clock.time).toISOString() }],
    });

    setup.clock.time += 10;

    return { state: 'sent', messageKey: `message${payload.position}` };
  });
  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)).toMatchObject({ state: 'pending', current_part: 1 });
  expect(setup.send).toHaveBeenCalledTimes(1);

  await setup.worker.stop();
  await createDeliveryWorker(setup.dependencies).tick();

  const saved = setup.repository.getDelivery(1)!;

  expect(saved.state).toBe('sent');
  expect(saved.current_part).toBe(2);
  expect(saved.parts.map((item) => item.message_key)).toEqual(['message0', 'message1']);
  expect(saved.parts.map((item) => item.history.map((attempt) => attempt.state))).toEqual([
    ['sent'],
    ['sent'],
  ]);
  expect(saved.parts[0]!.history[0]!.updated_at).not.toBe(timestamp);
  expect(setup.send.mock.calls.map((call) => call[1].text)).toEqual(['first', 'second']);
});

test('recovery converts an interrupted part and attempt to uncertainty without replaying or advancing its lane', async () => {
  const sending = part({
    state: 'sending',
    attempts: 1,
    history: [{ state: 'sending', error: null, inserted_at: timestamp, updated_at: timestamp }],
  });
  const setup = fixture({ deliveries: [delivery({ parts: [sending] }), delivery({ id: 2 })] });

  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)).toMatchObject({
    state: 'uncertain',
    current_part: 0,
    parts: [{ state: 'uncertain', attempts: 1, history: [{ state: 'uncertain' }] }],
  });

  await setup.worker.tick();

  expect(setup.repository.getDelivery(2)?.state).toBe('pending');
  expect(setup.send).not.toHaveBeenCalled();
});

test('a sending attempt hidden in a pending part is recovered conservatively', async () => {
  const interrupted = part({
    attempts: 1,
    history: [{ state: 'sending', error: null, inserted_at: null, updated_at: null }],
  });
  const setup = fixture({ deliveries: [delivery({ parts: [interrupted] })] });

  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)?.state).toBe('uncertain');
  expect(setup.send).not.toHaveBeenCalled();
});

test('connection rate limits preserve receipts, attempts, cooldown and multipart progress across restart', async () => {
  const setup = fixture({
    deliveries: [delivery({ parts: [part(), part({ position: 1, text: 'later' })] })],
  });

  setup.send.mockResolvedValueOnce({ state: 'sent', messageKey: 'firstReceipt' });
  setup.send.mockResolvedValueOnce({ state: 'rateLimited', retryAfterMs: 60_000 });
  await setup.worker.tick();
  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)).toMatchObject({
    current_part: 1,
    parts: [
      { state: 'sent', message_key: 'firstReceipt' },
      { state: 'pending', history: [{ state: 'rate_limited' }] },
    ],
  });

  await setup.worker.stop();

  const restarted = createDeliveryWorker(setup.dependencies);

  await restarted.tick();

  expect(setup.send).toHaveBeenCalledTimes(2);

  setup.clock.time += 60_000;
  await restarted.tick();

  expect(setup.repository.getDelivery(1)).toMatchObject({
    state: 'sent',
    parts: [
      { message_key: 'firstReceipt', attempts: 1 },
      {
        message_key: 'receipt',
        attempts: 2,
        history: [{ state: 'rate_limited' }, { state: 'sent' }],
      },
    ],
  });
});

test.each([0, 1, 1000])(
  'honors retry-after %ims on every attempt with only the legacy 1ms floor',
  async (retryAfterMs) => {
    const setup = fixture();
    const delay = Math.max(1, retryAfterMs);

    setup.send.mockResolvedValue({ state: 'rateLimited', retryAfterMs });

    for (const attempt of [1, 2, 3]) {
      await setup.worker.tick();

      expect(setup.repository.getConnection(1)?.next_attempt_at).toBe(
        channelTimestamp(new Date(setup.clock.time + delay)),
      );

      setup.clock.time += delay - 1;
      await setup.worker.tick();

      expect(setup.send).toHaveBeenCalledTimes(attempt);

      setup.clock.time += 1;
    }
  },
);

test('rate limiting one destination also delays other destinations on that connection', async () => {
  const setup = fixture({
    deliveries: [delivery(), delivery({ id: 2, destination: { channel_key: 'elsewhere' } })],
  });
  const long = heldSend();
  const short = heldSend();

  setup.send.mockImplementation((outbound) => (outbound.id === 1 ? long.result : short.result));

  const scan = setup.worker.tick();

  await Promise.resolve();
  long.release({ state: 'rateLimited', retryAfterMs: 60_000 });
  await Promise.resolve();
  short.release({ state: 'rateLimited', retryAfterMs: 5_000 });
  await scan;

  expect(setup.repository.getConnection(1)?.next_attempt_at).toBe('2026-07-17T00:01:00.000Z');

  await setup.worker.tick();

  expect(setup.send).toHaveBeenCalledTimes(2);
});

test('an uncertain bot does not fence another connection at the same physical Discord destination', async () => {
  const prior = delivery({
    state: 'uncertain',
    parts: [part({ state: 'uncertain' })],
    destination: { channel_key: '77' },
  });
  const next = delivery({
    id: 2,
    connection_id: 2,
    binding_id: 2,
    connection_epoch: 9,
    destination: { channel_key: 'parent', thread_key: '77' },
  });
  const setup = fixture({
    deliveries: [prior, next],
    connections: [
      connection({ bot_id: 'bot1' }),
      connection({ id: 2, bot_id: 'bot2', epoch: 9, credential_fingerprint: 'rotated' }),
    ],
    bindings: [
      binding(),
      binding({ id: 2, connection_id: 2, channel_key: 'parent', thread_key: '77' }),
    ],
  });

  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)?.state).toBe('uncertain');
  expect(setup.repository.getDelivery(2)?.state).toBe('sent');
  expect(setup.send).toHaveBeenCalledTimes(1);
});

test('physical Discord aliases stay fenced within one connection across credentials and binding resets', async () => {
  const prior = delivery({
    state: 'uncertain',
    parts: [part({ state: 'uncertain' })],
    destination: { channel_key: '77' },
  });
  const next = delivery({
    id: 2,
    binding_id: 2,
    connection_epoch: 9,
    destination: { channel_key: 'parent', thread_key: '77' },
  });
  const setup = fixture({
    deliveries: [prior, next],
    connections: [connection({ epoch: 9, credential_fingerprint: 'rotated' })],
    bindings: [
      binding({ state: 'retired' }),
      binding({ id: 2, channel_key: 'parent', thread_key: '77' }),
    ],
  });

  await setup.worker.tick();

  expect(setup.repository.getDelivery(2)?.state).toBe('pending');
  expect(setup.send).not.toHaveBeenCalled();
});

test('Telegram topics have distinct physical ordering lanes', async () => {
  const prior = delivery({
    state: 'uncertain',
    destination: { channel_key: 'chat', thread_key: 'one' },
    parts: [part({ state: 'uncertain' })],
  });
  const next = delivery({ id: 2, destination: { channel_key: 'chat', thread_key: 'two' } });
  const setup = fixture({
    deliveries: [prior, next],
    connections: [connection({ provider: 'telegram' })],
  });

  await setup.worker.tick();

  expect(setup.repository.getDelivery(2)?.state).toBe('sent');
});

test.each(['uncertain', 'rejected'] as const)(
  'a provider %s outcome is terminal and never retried',
  async (state) => {
    const setup = fixture();

    setup.send.mockResolvedValue({ state, error: 'safe_failure' });
    await setup.worker.tick();
    await setup.worker.tick();

    expect(setup.repository.getDelivery(1)).toMatchObject({
      state,
      parts: [{ state, attempts: 1, history: [{ state, error: 'safe_failure' }] }],
    });
    expect(setup.send).toHaveBeenCalledTimes(1);
  },
);

test.each([
  { state: 'sent' as const, messageKey: '' },
  { state: 'rateLimited' as const, retryAfterMs: Number.NaN },
])('invalid provider outcomes fail closed without retry', async (outcome) => {
  const setup = fixture();

  setup.send.mockResolvedValue(outcome);
  await setup.worker.tick();
  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)?.state).toBe('uncertain');
  expect(setup.send).toHaveBeenCalledTimes(1);
});

test('thrown provider exceptions become safe uncertainty diagnostics', async () => {
  const setup = fixture();

  setup.send.mockRejectedValue(new Error('private-token HTTP body'));
  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)).toMatchObject({
    state: 'uncertain',
    error: 'transport_failure',
  });
  expect(JSON.stringify(setup.repository.getDelivery(1))).not.toContain('private-token');
});

test('failed persistence before a request prevents transport and reports no secret details', async () => {
  const setup = fixture();

  vi.spyOn(setup.repository, 'updateDelivery').mockImplementation(() => {
    throw new Error('private database detail');
  });

  await expect(setup.worker.tick()).rejects.toThrow('delivery_worker_failed');
  expect(setup.send).not.toHaveBeenCalled();
  expect(setup.onError.mock.calls[0]?.[0].message).toBe('delivery_worker_failed');
});

test('failed receipt persistence rolls back and restart records uncertainty instead of replaying', async () => {
  const setup = fixture();
  const original = setup.repository.updateDelivery;

  vi.spyOn(setup.repository, 'updateDelivery').mockImplementation((id, changes) => {
    if (changes.parts?.some((item) => item.state === 'sent')) throw new Error('storage_failed');

    return original(id, changes);
  });

  await expect(setup.worker.tick()).rejects.toThrow('delivery_worker_failed');
  expect(setup.repository.getDelivery(1)?.parts[0]?.state).toBe('sending');

  setup.repository.updateDelivery = original;
  await createDeliveryWorker(setup.dependencies).tick();

  expect(setup.repository.getDelivery(1)?.state).toBe('uncertain');
  expect(setup.send).toHaveBeenCalledTimes(1);
});

test('a failed cooldown transaction does not leave a retryable part without its cooldown', async () => {
  const setup = fixture();

  setup.send.mockResolvedValue({ state: 'rateLimited', retryAfterMs: 1_000 });
  vi.spyOn(setup.repository, 'updateConnection').mockImplementation(() => {
    throw new Error('storage_failed');
  });

  await expect(setup.worker.tick()).rejects.toThrow('delivery_worker_failed');
  expect(setup.repository.getDelivery(1)?.parts[0]?.state).toBe('sending');

  await createDeliveryWorker(setup.dependencies).tick();

  expect(setup.repository.getDelivery(1)?.state).toBe('uncertain');
  expect(setup.send).toHaveBeenCalledTimes(1);
});
