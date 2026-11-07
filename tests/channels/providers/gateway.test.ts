import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDiscordProvider, discordIntents } from '../../../src/channel/discord/index.ts';
import { connection, FakeSocket, savedEvent, sink } from './fixtures.ts';
import type { DiscordFetch } from '../../../src/channel/discord/index.ts';
import { deferred } from '../../channelsFixture.ts';

const stops: Array<() => Promise<void>> = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});

afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()));
  vi.useRealTimers();
});

async function gateway(
  cursor: string | null = null,
  fetch: DiscordFetch = async () => {
    throw new Error('no HTTP');
  },
) {
  const sockets: Array<FakeSocket> = [];
  const urls: Array<string> = [];
  const receiver = sink();
  const onError = vi.fn();
  const adapter = createDiscordProvider({
    fetch,
    findThread: () => undefined,
    random: () => 0.5,
    onError,
    socket: (url) => {
      urls.push(url);

      const socket = new FakeSocket();

      sockets.push(socket);

      return socket.port();
    },
  });

  stops.push(await adapter.start({ ...connection(), cursor }, 'secret', receiver));
  await vi.advanceTimersByTimeAsync(0);

  return { adapter, sockets, urls, receiver, onError };
}

function ready(socket: FakeSocket) {
  socket.frame({ op: 10, d: { heartbeat_interval: 1000 } });
  socket.frame({
    op: 0,
    s: 0,
    t: 'READY',
    d: { session_id: 'session', resume_gateway_url: 'wss://gateway-us-east1-b.discord.gg' },
  });
}

describe('Discord Gateway lifecycle', () => {
  it('identifies with all intents, heartbeats latest sequence, and resumes only durable events', async () => {
    const state = await gateway();

    ready(state.sockets[0]!);
    await vi.advanceTimersByTimeAsync(0);

    expect(state.sockets[0]?.sent[0]).toMatchObject({
      op: 2,
      d: { token: 'secret', intents: discordIntents },
    });

    state.sockets[0]!.frame({
      op: 0,
      s: 1,
      t: 'MESSAGE_CREATE',
      d: { id: '30', channel_id: '20', author: { id: '7' }, content: 'hello' },
    });
    await vi.advanceTimersByTimeAsync(500);

    expect(state.receiver.receive).toHaveBeenCalledWith(
      expect.objectContaining({ event_key: 'discord:MESSAGE_CREATE:30' }),
    );
    expect(state.sockets[0]?.sent.at(-1)).toEqual({ op: 1, d: 1 });

    state.sockets[0]!.frame({ op: 11, d: null });
    state.sockets[0]!.frame({ op: 7, d: null });
    await vi.advanceTimersByTimeAsync(2500);
    state.sockets[1]!.frame({ op: 10, d: { heartbeat_interval: 1000 } });

    expect(state.urls[1]).toBe('wss://gateway-us-east1-b.discord.gg/?v=10&encoding=json');
    expect(state.sockets[1]?.sent[0]).toEqual({
      op: 6,
      d: { token: 'secret', session_id: 'session', seq: 1 },
    });

    const persisted = vi.mocked(state.receiver.updateCursor).mock.calls.at(-1)?.[0];

    expect(JSON.parse(persisted!)).toMatchObject({ sessionId: 'session', sequence: 1 });
    expect(persisted).not.toContain('secret');
  });

  it('detects missing heartbeat ACK and aborts the old socket before reconnecting', async () => {
    const state = await gateway();

    ready(state.sockets[0]!);
    await vi.advanceTimersByTimeAsync(1500);

    expect(state.sockets[0]?.closed).toBe(true);
    expect(state.sockets[0]?.closeCode).toBe(4000);

    await vi.advanceTimersByTimeAsync(2500);

    expect(state.sockets).toHaveLength(2);
  });

  it('non-resumable invalid sessions re-identify after jitter; privileged-intent errors stop', async () => {
    const state = await gateway();

    ready(state.sockets[0]!);
    await vi.advanceTimersByTimeAsync(0);
    state.sockets[0]!.frame({ op: 9, d: false });
    await vi.advanceTimersByTimeAsync(3000);
    state.sockets[1]!.frame({ op: 10, d: { heartbeat_interval: 1000 } });

    expect(state.sockets[1]?.sent[0]?.op).toBe(2);

    state.sockets[1]!.disconnect(4014);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(state.onError).toHaveBeenCalledWith('gateway_close:4014');
    expect(state.receiver.failed).toHaveBeenCalledWith('gateway_close:4014');
    expect(state.sockets).toHaveLength(2);
  });

  it('never advances a resume cursor past failed admission', async () => {
    const state = await gateway();

    ready(state.sockets[0]!);
    await vi.advanceTimersByTimeAsync(0);
    vi.mocked(state.receiver.receive).mockRejectedValueOnce(new Error('storage_busy'));
    state.sockets[0]!.frame({
      op: 0,
      s: 1,
      t: 'MESSAGE_CREATE',
      d: { id: '30', channel_id: '20', author: { id: '7' } },
    });
    await vi.advanceTimersByTimeAsync(2500);
    state.sockets[1]!.frame({ op: 10, d: { heartbeat_interval: 1000 } });

    expect(state.sockets[1]?.sent[0]).toMatchObject({ op: 6, d: { seq: 0 } });
  });
});

async function drainGatewayAdmission() {
  const state = await gateway();

  ready(state.sockets[0]!);
  await vi.advanceTimersByTimeAsync(0);

  const held = deferred<void>();

  vi.mocked(state.receiver.receive).mockImplementation(async (event) => {
    await held.promise;

    return savedEvent(event);
  });

  for (const sequence of [1, 2])
    state.sockets[0]!.frame({
      op: 0,
      s: sequence,
      t: 'MESSAGE_CREATE',
      d: { id: String(sequence), channel_id: '20', author: { id: '7' } },
    });

  await vi.advanceTimersByTimeAsync(0);

  expect(state.receiver.receive).toHaveBeenCalledOnce();

  let closed = false;
  const stopping = stops[0]!().then(() => {
    closed = true;
  });

  try {
    await vi.advanceTimersByTimeAsync(0);

    expect(state.sockets[0]?.closed).toBe(true);
    expect(closed).toBe(false);
  } finally {
    held.resolve();
    await stopping;
  }

  expect(state.receiver.receive).toHaveBeenCalledOnce();
  expect(state.receiver.updateCursor).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
}

describe('Discord Gateway in-flight shutdown drain', () => {
  it(
    'stop drains an admitted sink callback and abandons queued admissions without a late cursor commit',
    drainGatewayAdmission,
  );

  it('stop drains an already-running durable cursor update', async () => {
    const state = await gateway();
    const held = deferred<void>();

    vi.mocked(state.receiver.updateCursor).mockImplementation(() => held.promise);
    ready(state.sockets[0]!);
    await vi.advanceTimersByTimeAsync(0);

    expect(state.receiver.updateCursor).toHaveBeenCalledOnce();

    let closed = false;
    const stopping = stops[0]!().then(() => {
      closed = true;
    });

    try {
      await vi.advanceTimersByTimeAsync(0);

      expect(closed).toBe(false);
    } finally {
      held.resolve();
      await stopping;
    }

    expect(state.receiver.updateCursor).toHaveBeenCalledOnce();
  });

  it('stop also drains concurrent interaction ACKs even when their queued commit was abandoned', async () => {
    const ack = deferred<Response>();
    const fetch = vi.fn<DiscordFetch>(() => ack.promise);
    const state = await gateway(null, fetch);

    ready(state.sockets[0]!);
    await vi.advanceTimersByTimeAsync(1);
    state.sockets[0]!.frame({
      op: 0,
      s: 1,
      t: 'INTERACTION_CREATE',
      d: {
        id: String(BigInt(Date.now() - 1_420_070_400_000) << 22n),
        channel_id: '20',
        member: { user: { id: '7' } },
        token: 'fixturePrivate',
        type: 2,
        data: { name: 'status' },
      },
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(fetch).toHaveBeenCalledOnce();

    let closed = false;
    const stopping = stops[0]!().then(() => {
      closed = true;
    });

    try {
      await vi.advanceTimersByTimeAsync(0);

      expect(closed).toBe(false);
    } finally {
      ack.resolve(new Response(null, { status: 204 }));
      await stopping;
    }

    expect(state.receiver.receive).not.toHaveBeenCalled();
    expect(state.receiver.updateCursor).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});

async function boundGatewayBacklog() {
  const state = await gateway();

  ready(state.sockets[0]!);
  await vi.advanceTimersByTimeAsync(0);

  for (let sequence = 1; sequence <= 257; sequence++) {
    state.sockets[0]!.frame({
      op: 0,
      s: sequence,
      t: 'MESSAGE_CREATE',
      d: { id: String(sequence), channel_id: '20', author: { id: '7' } },
    });
  }

  await vi.advanceTimersByTimeAsync(0);

  expect(state.sockets[0]?.closed).toBe(true);
  expect(state.receiver.receive).not.toHaveBeenCalled();
}

async function exhaustGatewayReconnects() {
  const socket = vi.fn(() => {
    throw new Error('unavailable');
  });
  const onError = vi.fn();
  const adapter = createDiscordProvider({
    fetch: async () => new Response(),
    socket,
    findThread: () => undefined,
    random: () => 0,
    onError,
  });
  const receiver = sink();

  stops.push(await adapter.start(connection(), 'secret', receiver));
  await vi.runAllTimersAsync();

  expect(socket).toHaveBeenCalledTimes(8);
  expect(onError).toHaveBeenCalledWith('gateway_reconnect_exhausted');
  expect(receiver.failed).toHaveBeenCalledWith('gateway_reconnect_exhausted');
}

describe('Discord Gateway bounds and shutdown', () => {
  it(
    'bounds dispatch backlog and abandons stale sockets without retaining unbounded work',
    boundGatewayBacklog,
  );

  it(
    'bounds failed reconnect attempts and honors shutdown during backoff',
    exhaustGatewayReconnects,
  );

  it('resumes durable sessions after restart and responds to server heartbeat requests', async () => {
    const state = await gateway(
      JSON.stringify({ sessionId: 'saved', sequence: 12, resumeUrl: 'wss://gateway.discord.gg' }),
    );

    state.sockets[0]!.frame({ op: 10, d: { heartbeat_interval: 1000 } });

    expect(state.sockets[0]?.sent[0]).toMatchObject({ op: 6, d: { session_id: 'saved', seq: 12 } });

    state.sockets[0]!.frame({ op: 1, d: null });

    expect(state.sockets[0]?.sent.at(-1)).toEqual({ op: 1, d: 12 });
  });

  it('stops during the handshake and rejects dispatches after credential revocation', async () => {
    const first = await gateway();

    await stops[0]!();

    expect(first.sockets[0]?.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    const second = await gateway();

    ready(second.sockets[0]!);
    await vi.advanceTimersByTimeAsync(0);
    vi.mocked(second.receiver.current).mockResolvedValue(false);
    second.sockets[0]!.frame({
      op: 0,
      s: 1,
      t: 'MESSAGE_CREATE',
      d: { id: '30', channel_id: '20', author: { id: '7' } },
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(second.sockets[0]?.closed).toBe(true);
    expect(second.receiver.receive).not.toHaveBeenCalled();
    expect(second.onError).toHaveBeenCalledWith('forbidden_or_stale');
  });

  it('reports unexpected lifecycle failures to the domain without leaking details', async () => {
    const receiver = sink();

    vi.mocked(receiver.current).mockRejectedValueOnce(new Error('private token'));

    const adapter = createDiscordProvider({
      fetch: async () => new Response(),
      findThread: () => undefined,
      socket: () => new FakeSocket().port(),
    });

    stops.push(await adapter.start(connection(), 'secret', receiver));
    await vi.advanceTimersByTimeAsync(0);

    expect(receiver.failed).toHaveBeenCalledWith('gateway_failure');
  });

  it('rejects credential-bearing or foreign resume URLs', async () => {
    const state = await gateway();

    state.sockets[0]!.frame({ op: 10, d: { heartbeat_interval: 1000 } });
    state.sockets[0]!.frame({
      op: 0,
      s: 0,
      t: 'READY',
      d: { session_id: 'session', resume_gateway_url: 'wss://attacker.invalid' },
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(state.sockets[0]?.closed).toBe(true);
    expect(state.receiver.updateCursor).not.toHaveBeenCalled();
  });
});
