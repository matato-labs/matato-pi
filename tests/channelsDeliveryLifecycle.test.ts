import { afterEach, expect, test, vi } from 'vitest';

import {
  binding,
  connection,
  delivery,
  fixture,
  heldSend,
  part,
  timestamp,
} from './channelsDeliveryFixtures.ts';

afterEach(() => {
  vi.useRealTimers();
});

test.each(['epoch', 'enabled', 'fingerprint'] as const)(
  '%s revocation cancels active sends and ignores late receipts',
  async (field) => {
    const setup = fixture();
    const held = heldSend();

    setup.send.mockReturnValue(held.result);

    const firstScan = setup.worker.tick();

    await Promise.resolve();

    const changes = {
      epoch: { epoch: 2 },
      enabled: { enabled: false },
      fingerprint: { credential_fingerprint: 'rotated' },
    };

    setup.repository.updateConnection(1, changes[field]);
    await setup.worker.tick();
    await firstScan;

    expect(setup.send.mock.calls[0]?.[2].aborted).toBe(true);
    expect(setup.repository.getDelivery(1)?.state).toBe('uncertain');

    held.release({ state: 'sent', messageKey: 'tooLate' });
    await Promise.resolve();
    await setup.worker.tick();

    expect(setup.repository.getDelivery(1)?.parts[0]?.message_key).toBeNull();
    expect(setup.send).toHaveBeenCalledTimes(1);
  },
);

test.each([connection({ epoch: 2 }), connection({ enabled: false })])(
  'stale connection authority cancels pending deliveries before any attempt',
  async (current) => {
    const setup = fixture({ connections: [current] });

    await setup.worker.tick();

    expect(setup.repository.getDelivery(1)).toMatchObject({
      state: 'cancelled',
      parts: [{ attempts: 0 }],
    });
    expect(setup.send).not.toHaveBeenCalled();
  },
);

test('stale bindings and unverified explicit destinations are fenced before transport', async () => {
  const setup = fixture({
    deliveries: [
      delivery({ binding_epoch: 0 }),
      delivery({
        id: 2,
        binding_id: null,
        binding_epoch: null,
        destination: { channel_key: 'spoof' },
      }),
    ],
  });

  await setup.worker.tick();

  expect(setup.repository.listDeliveries().map((item) => item.state)).toEqual([
    'cancelled',
    'cancelled',
  ]);
  expect(setup.send).not.toHaveBeenCalled();
});

test('an explicit unbound delivery requires an exact verified guild and thread', async () => {
  const setup = fixture({
    deliveries: [
      delivery({
        binding_id: null,
        binding_epoch: null,
        destination: { channel_key: 'parent', guild_key: 'guild', thread_key: 'thread' },
      }),
    ],
    bindings: [binding({ channel_key: 'parent', guild_key: 'guild', thread_key: 'thread' })],
  });

  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)?.state).toBe('sent');
});

test('credential preflight is checked again after the attempt is persisted', async () => {
  const setup = fixture();

  setup.authorize.mockImplementation((outbound) =>
    outbound.parts[0]?.state === 'sending' ? 'revoked' : 'authorized',
  );
  await setup.worker.tick();

  expect(setup.send).not.toHaveBeenCalled();
  expect(setup.repository.getDelivery(1)).toMatchObject({
    state: 'cancelled',
    parts: [
      {
        attempts: 1,
        state: 'rejected',
        history: [{ state: 'rejected', error: 'revoked_before_send' }],
      },
    ],
  });
});

test('deferred authorization does not begin an attempt or consume the delivery', async () => {
  const setup = fixture();

  setup.authorize.mockReturnValue('deferred');
  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)).toMatchObject({
    state: 'pending',
    parts: [{ attempts: 0 }],
  });

  setup.authorize.mockReturnValue('authorized');
  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)?.state).toBe('sent');
});

test('disconnected routes wait without transport until they reconnect', async () => {
  const setup = fixture({ connections: [connection({ state: 'disconnected' })] });

  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)?.state).toBe('pending');

  setup.repository.updateConnection(1, { state: 'connected' });
  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)?.state).toBe('sent');
});

test('concurrent scans cannot duplicate an attempt or overtake a pending physical destination', async () => {
  const setup = fixture({ deliveries: [delivery(), delivery({ id: 2 })] });
  const held = heldSend();

  setup.send.mockReturnValue(held.result);

  const first = setup.worker.tick();
  const second = setup.worker.tick();

  await Promise.resolve();

  expect(setup.send).toHaveBeenCalledTimes(1);
  expect(() => setup.worker.recover()).toThrow('delivery_worker_busy');

  held.release({ state: 'sent', messageKey: 'first' });
  await Promise.all([first, second]);

  expect(setup.repository.getDelivery(2)?.state).toBe('pending');

  setup.send.mockResolvedValue({ state: 'sent', messageKey: 'second' });
  await setup.worker.tick();

  expect(setup.repository.getDelivery(2)?.parts[0]?.message_key).toBe('second');
});

test('only eight sends run concurrently and graceful stop aborts without waiting on transport', async () => {
  const deliveries = Array.from({ length: 12 }, (_, index) =>
    delivery({ id: index + 1, destination: { channel_key: `channel${index}` } }),
  );
  const setup = fixture({ deliveries });
  const held = heldSend();

  setup.send.mockReturnValue(held.result);

  const scan = setup.worker.tick();

  await Promise.resolve();

  expect(setup.send).toHaveBeenCalledTimes(8);

  await setup.worker.stop();
  await scan;

  expect(setup.send.mock.calls.every((call) => call[2].aborted)).toBe(true);
  expect(setup.repository.listDeliveries(['uncertain'])).toHaveLength(8);
  expect(setup.repository.listDeliveries(['pending'])).toHaveLength(4);

  await setup.worker.tick();

  expect(setup.send).toHaveBeenCalledTimes(8);
});

test('timeout marks a send uncertain and a late provider receipt cannot revive it', async () => {
  vi.useFakeTimers();

  const setup = fixture();
  const held = heldSend();

  setup.send.mockReturnValue(held.result);

  const scan = setup.worker.tick();

  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(16_000);
  await scan;

  expect(setup.repository.getDelivery(1)).toMatchObject({
    state: 'uncertain',
    error: 'send_timeout',
  });

  held.release({ state: 'sent', messageKey: 'late' });
  await Promise.resolve();
  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)?.parts[0]?.message_key).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

test('start is idempotent and stop removes scheduling before a fresh restart', async () => {
  vi.useFakeTimers();

  const setup = fixture();

  await setup.worker.start();
  await setup.worker.start();
  await vi.advanceTimersByTimeAsync(1_000);

  expect(setup.send).toHaveBeenCalledTimes(1);

  await setup.worker.stop();

  expect(vi.getTimerCount()).toBe(0);

  await setup.worker.start();
  await vi.advanceTimersByTimeAsync(2_000);

  expect(setup.send).toHaveBeenCalledTimes(1);

  await setup.worker.stop();
});

test('hanging reactions reserve six slots for messages and stop remains bounded', async () => {
  const reactions = Array.from({ length: 8 }, (_, index) =>
    delivery({
      id: index + 1,
      purpose: 'lifecycle',
      operation: 'reaction_add',
      destination: { channel_key: `reaction${index}` },
    }),
  );
  const setup = fixture({ deliveries: [...reactions, delivery({ id: 9 })] });
  let persisted: () => void = () => {};
  const receiptSaved = new Promise<void>((resolve) => {
    persisted = resolve;
  });
  const update = setup.repository.updateDelivery;

  vi.spyOn(setup.repository, 'updateDelivery').mockImplementation((id, changes) => {
    const saved = update(id, changes);

    if (id === 9 && saved.state === 'sent') persisted();

    return saved;
  });

  const held = heldSend();

  setup.send.mockImplementation(async (outbound) =>
    outbound.purpose === 'lifecycle' ? held.result : { state: 'sent', messageKey: 'message' },
  );

  const scan = setup.worker.tick();

  await Promise.resolve();

  expect(setup.send.mock.calls.map((call) => call[0].purpose)).toEqual([
    'lifecycle',
    'lifecycle',
    'explicit',
  ]);

  await receiptSaved;
  await setup.worker.stop();
  await scan;

  expect(setup.repository.getDelivery(9)?.state).toBe('sent');
});

test('ambiguous reactions do not block a terminal reaction or an explicit message', async () => {
  const setup = fixture({
    deliveries: [
      delivery({
        purpose: 'lifecycle',
        operation: 'reaction_add',
        state: 'uncertain',
        parts: [part({ state: 'uncertain' })],
      }),
      delivery({ id: 2, purpose: 'lifecycle', operation: 'reaction_remove' }),
      delivery({ id: 3 }),
    ],
  });

  await setup.worker.tick();

  expect(setup.repository.listDeliveries().map((item) => item.state)).toEqual([
    'uncertain',
    'sent',
    'sent',
  ]);
});

test.each(['discord', 'telegram'] as const)(
  '%s reaction rate limits are terminal and never install a connection cooldown',
  async (provider) => {
    const setup = fixture({
      connections: [connection({ provider })],
      deliveries: [
        delivery({
          purpose: 'lifecycle',
          operation: provider === 'discord' ? 'reaction_add' : 'reaction_set',
        }),
        delivery({ id: 2 }),
      ],
    });

    setup.send.mockImplementation(async (outbound) =>
      outbound.purpose === 'lifecycle'
        ? { state: 'rateLimited', retryAfterMs: 60_000 }
        : { state: 'sent', messageKey: 'message' },
    );
    await setup.worker.tick();

    expect(setup.repository.getDelivery(1)).toMatchObject({
      state: 'rejected',
      error: 'reaction_rate_limited',
    });
    expect(setup.repository.getDelivery(2)?.state).toBe('sent');
    expect(setup.repository.getConnection(1)?.next_attempt_at).toBeNull();
  },
);

test.each(['automation'])('legacy %s forwarding never reaches a provider', async (purpose) => {
  const setup = fixture({ deliveries: [delivery({ purpose })] });

  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)?.state).toBe('rejected');
  expect(setup.send).not.toHaveBeenCalled();
});

test.each([
  'edit',
  'pin',
  'unpin',
  'pin_message',
  'unpin_message',
  'delete_message',
  'add_role',
  'remove_role',
  'create_thread',
])('native operation %s stays disabled even with legacy configuration', async (operation) => {
  const setup = fixture({
    deliveries: [delivery({ operation })],
    connections: [connection({ config: { native_actions: [operation] } })],
  });

  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)?.state).toBe('rejected');
  expect(setup.send).not.toHaveBeenCalled();
});

test('conversation creation, recovery and even revoked conversation records remain parent owned', async () => {
  const sending = part({
    state: 'sending',
    attempts: 1,
    history: [{ state: 'sending', error: null, inserted_at: timestamp, updated_at: timestamp }],
  });
  const conversation = delivery({
    purpose: 'conversation',
    operation: 'create_thread',
    parts: [sending],
    connection_epoch: 0,
  });
  const setup = fixture({ deliveries: [conversation] });

  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)).toEqual(conversation);
  expect(setup.send).not.toHaveBeenCalled();
});

test('finishing an already cancelled delivery preserves the receipt but cannot resurrect its state', async () => {
  const setup = fixture();
  const held = heldSend();

  setup.send.mockReturnValue(held.result);

  const scan = setup.worker.tick();

  await Promise.resolve();
  setup.repository.updateDelivery(1, { state: 'cancelled' });
  held.release({ state: 'sent', messageKey: 'knownReceipt' });
  await scan;

  expect(setup.repository.getDelivery(1)).toMatchObject({
    state: 'cancelled',
    parts: [{ state: 'sent', message_key: 'knownReceipt' }],
  });
});

test('cancelling an in flight request cannot release its physical destination fence', async () => {
  const setup = fixture({ deliveries: [delivery(), delivery({ id: 2 })] });
  const held = heldSend();

  setup.send.mockReturnValue(held.result);

  const scan = setup.worker.tick();

  await Promise.resolve();
  setup.repository.updateDelivery(1, { state: 'cancelled' });

  const rescanned = setup.worker.tick();

  await Promise.resolve();

  expect(setup.send).toHaveBeenCalledTimes(1);

  held.release({ state: 'uncertain', error: 'transport_failure' });
  await Promise.all([scan, rescanned]);
  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)?.state).toBe('uncertain');
  expect(setup.repository.getDelivery(2)?.state).toBe('pending');
  expect(setup.send).toHaveBeenCalledTimes(1);
});

test('recovery also retains uncertainty when cancellation preceded a crash', async () => {
  const interrupted = delivery({
    state: 'cancelled',
    parts: [part({ state: 'sending', attempts: 1 })],
  });
  const setup = fixture({ deliveries: [interrupted, delivery({ id: 2 })] });

  await setup.worker.tick();

  expect(setup.repository.getDelivery(1)?.state).toBe('uncertain');
  expect(setup.repository.getDelivery(2)?.state).toBe('pending');
  expect(setup.send).not.toHaveBeenCalled();
});
