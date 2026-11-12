import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createChannels } from '../src/channel/index.ts';
import type { Channels, CompletedChannelTurn } from '../src/channel/index.ts';
import { createChannelsRepository } from '../src/storage/channelsRepository.ts';
import { openDatabase } from '../src/storage/database.ts';
import { channelEvent, channelsFixture, deferred } from './channelsFixture.ts';

let fixture: ReturnType<typeof channelsFixture>;
let restarted: Channels | undefined;
let reopened: ReturnType<typeof openDatabase> | undefined;

beforeEach(() => {
  fixture = channelsFixture();
});

afterEach(async () => {
  await restarted?.stop();
  reopened?.close();
  restarted = undefined;
  reopened = undefined;
  await fixture.close();
});

function store(turn: CompletedChannelTurn) {
  fixture.turns.set(turn.id, turn);

  if (turn.source_key) fixture.sources.set(turn.source_key, turn);

  return turn;
}

function continuation(
  source: CompletedChannelTurn,
  key = 'bot-result:child',
): CompletedChannelTurn {
  return {
    id: `turn:${key}`,
    session_id: source.session_id,
    source_kind: 'bot_result',
    source_key: key,
    status: 'queued',
    result: null,
  };
}

async function finish(
  turn: CompletedChannelTurn,
  result = 'Final answer',
  channels = fixture.channels,
) {
  const completed = store({ ...turn, status: 'completed', result });

  await channels.completeTurn(completed);
  await channels.tick();

  return completed;
}

async function discordSource() {
  const connection = await fixture.channels.saveIntegration('discord', 'token', ['7'], '20');
  const event = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('first', { channel_key: '20', guild_key: '10', thread_key: '201' }),
  );

  await fixture.channels.flush();

  const admitted = fixture.repository.getEvent(event.id)!;
  const turn = store({
    id: admitted.turn_id!,
    session_id: fixture.repository.getBinding(event.binding_id!)!.session_id!,
    source_kind: 'channel',
    source_key: `channel:${event.id}`,
    status: 'running',
    result: null,
  });

  return { connection, event, turn };
}

async function restartChannels() {
  await fixture.channels.stop();
  reopened = openDatabase(join(fixture.root, 'channels.sqlite'));
  restarted = createChannels({
    repository: createChannelsRepository(reopened),
    sessions: fixture.sessions,
    secrets: {
      configured: () => true,
      get: async (key) => fixture.secrets.get(key) ?? null,
      put: async (key, value) => {
        fixture.secrets.set(key, value);
      },
    },
    providers: { telegram: fixture.provider, discord: fixture.provider },
  });

  return restarted;
}

it('pins a continuation synchronously to the original Discord thread while another thread becomes active', async () => {
  const { connection, event, turn } = await discordSource();
  const result = continuation(turn);

  fixture.channels.reserveContinuation(result.source_key!, turn);

  expect(fixture.repository.listDeliveries()).toMatchObject([
    { source_key: `turn:${turn.id}`, state: 'awaiting_result' },
    {
      source_key: result.source_key,
      state: 'awaiting_continuation',
      destination: { thread_key: '201' },
      parts: [],
    },
  ]);

  await fixture.channels.tick();

  expect(fixture.send).not.toHaveBeenCalled();

  await finish(turn, 'I delegated the work');

  expect(fixture.send.mock.calls.map(([request]) => request.part.text)).toEqual([
    'I delegated the work',
  ]);

  const second = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('second', { channel_key: '20', guild_key: '10', thread_key: '202' }),
  );

  await fixture.channels.flush();

  expect(second.binding_id).not.toBe(event.binding_id);
  expect(fixture.activeTurns.get(turn.session_id)?.source_key).toBe(`channel:${second.id}`);

  fixture.channels.reserveContinuation(result.source_key!, {
    ...turn,
    id: fixture.repository.getEvent(second.id)!.turn_id!,
    source_key: `channel:${second.id}`,
  });
  store(result);
  await fixture.channels.completeTurn(result);

  expect(
    fixture.repository
      .listDeliveries()
      .find((delivery) => delivery.source_key === result.source_key)?.state,
  ).toBe('awaiting_result');

  const completed = await finish(result);

  fixture.channels.reserveContinuation(result.source_key!, turn);
  await fixture.channels.completeTurn(completed);
  await fixture.channels.completeTurn(result);
  await fixture.channels.tick();

  expect(
    fixture.send.mock.calls.map(([request]) => [
      request.delivery.destination.thread_key,
      request.part.text,
    ]),
  ).toEqual([
    ['201', 'I delegated the work'],
    ['201', 'Final answer'],
  ]);
  expect(
    fixture.repository
      .listDeliveries()
      .filter((delivery) => delivery.source_key === result.source_key),
  ).toHaveLength(1);
});

it('does not block later replies while a delegated child has no continuation turn', async () => {
  const { connection, turn } = await discordSource();

  fixture.channels.reserveContinuation('bot-result:child', turn);
  await finish(turn, 'Delegated');

  const next = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('next', { channel_key: '20', guild_key: '10', thread_key: '201' }),
  );

  await fixture.channels.flush();

  const nextTurn = fixture.repository.getEvent(next.id)!.turn_id!;

  fixture.turns.set(nextTurn, { id: nextTurn, status: 'completed', result: 'Next reply' });
  await fixture.channels.flush();

  expect(fixture.send.mock.calls.map(([request]) => request.part.text)).toEqual([
    'Delegated',
    'Next reply',
  ]);
  expect(
    fixture.repository
      .listDeliveries()
      .find((delivery) => delivery.source_key === 'bot-result:child'),
  ).toMatchObject({
    state: 'awaiting_continuation',
    parts: [],
  });
});

it.each(['running', 'sent'])(
  'carries the same route through nested continuations with a %s source reservation',
  async (status) => {
    const { turn } = await discordSource();
    const first = continuation(turn);

    fixture.channels.reserveContinuation(first.source_key!, turn);
    await finish(turn, 'Delegated');
    store(first);
    await fixture.channels.completeTurn(first);

    const source =
      status === 'sent'
        ? await finish(first, 'First result')
        : store({ ...first, status: 'running' });
    const nested = continuation(first, 'bot-result:grandchild');

    fixture.channels.reserveContinuation(nested.source_key!, source);

    if (status === 'running') await finish(first, 'First result');

    store(nested);
    await fixture.channels.completeTurn(nested);
    await finish(nested, 'Nested result');

    expect(
      fixture.repository.listDeliveries().map((delivery) => [delivery.source_key, delivery.state]),
    ).toEqual([
      [`turn:${turn.id}`, 'sent'],
      [first.source_key, 'sent'],
      [nested.source_key, 'sent'],
    ]);
    expect(
      fixture.send.mock.calls.map(([request]) => [
        request.delivery.destination.thread_key,
        request.part.text,
      ]),
    ).toEqual([
      ['201', 'Delegated'],
      ['201', 'First result'],
      ['201', 'Nested result'],
    ]);
  },
);

it.each(['web', 'automation', 'automation_result', 'webhook', 'bot_message'])(
  'inherits the original %s reservation rather than an active Discord thread',
  async (kind) => {
    const { connection, turn: channelTurn } = await discordSource();
    const source = store({
      ...channelTurn,
      id: kind,
      source_kind: kind,
      source_key: kind,
      status: 'queued',
    });

    await fixture.channels.completeTurn(source);
    await fixture.channels.receiveEvent(
      connection.id,
      connection.epoch,
      channelEvent('other-thread', { channel_key: '20', guild_key: '10', thread_key: '202' }),
    );
    await fixture.channels.flush();

    const result = continuation(source);

    fixture.channels.reserveContinuation(result.source_key!, source);
    await finish(source, 'Base reply');
    store(result);
    await fixture.channels.completeTurn(result);
    await finish(result);

    const reservation = fixture.repository
      .listDeliveries()
      .find((delivery) => delivery.source_key === result.source_key)!;

    expect(reservation).toMatchObject({
      state: 'sent',
      connection_epoch: connection.epoch,
      destination: { channel_key: '20', thread_key: '201' },
    });
    expect(
      fixture.send.mock.calls.map(([request]) => request.delivery.destination.thread_key),
    ).toEqual(['201', '201']);
  },
);

it.each<Partial<CompletedChannelTurn>>([
  { source_key: 'channel:missing' },
  { id: 'differentTurn' },
  { session_id: 'differentSession' },
])('does not reserve a route for a mismatched channel source: %j', async (patch) => {
  const { turn } = await discordSource();

  fixture.channels.reserveContinuation('bot-result:child', { ...turn, ...patch });

  expect(fixture.repository.listDeliveries()).toEqual([]);
});

it('pins an admitted source before the channel admission acknowledgment links its turn', async () => {
  const { event, turn } = await discordSource();

  fixture.repository.updateEvent(event.id, { state: 'admitting', turn_id: null });

  const result = continuation(turn);

  fixture.channels.reserveContinuation(result.source_key!, turn);

  expect(fixture.repository.listDeliveries()).toMatchObject([
    { source_key: `turn:${turn.id}`, binding_id: event.binding_id },
    {
      source_key: result.source_key,
      binding_id: event.binding_id,
      destination: { thread_key: '201' },
    },
  ]);

  fixture.repository.updateEvent(event.id, { state: 'running', turn_id: turn.id });
  await finish(turn, 'Delegated');
  store(result);
  await finish(result);

  expect(fixture.send.mock.calls.map(([request]) => request.part.text)).toEqual([
    'Delegated',
    'Final answer',
  ]);
});

it('rolls route reservations back with the enclosing delegation transaction', async () => {
  const { turn } = await discordSource();

  expect(() =>
    fixture.repository.transaction(() => {
      fixture.channels.reserveContinuation('bot-result:child', turn);

      throw new Error('delegation_failed');
    }),
  ).toThrow('delegation_failed');
  expect(fixture.repository.listDeliveries()).toEqual([]);
});

it('does not route reply:none, unreserved results or historical source output', async () => {
  const { turn } = await discordSource();
  const result = store(continuation(turn));
  // reply:none never calls reserveContinuation.
  await fixture.channels.completeTurn(result);
  await finish(result);

  const historical = {
    ...turn,
    id: 'historical',
    source_kind: 'web',
    status: 'completed',
    result: 'Private history',
  };

  fixture.channels.reserveContinuation('bot-result:historical', historical);
  fixture.channels.reserveContinuation('bot-result:unreserved', {
    ...result,
    source_key: 'bot-result:missing',
  });
  await fixture.channels.completeTurn(historical);
  await fixture.channels.recover();
  await fixture.channels.tick();

  expect(fixture.repository.listDeliveries()).toEqual([]);
  expect(fixture.send).not.toHaveBeenCalled();
});

it.each(['target', 'binding', 'credential', 'disconnect'])(
  'keeps the old epochs after %s revocation before and after delegation',
  async (change) => {
    const { connection, event, turn } = await discordSource();
    const result = continuation(turn);

    fixture.channels.reserveContinuation(result.source_key!, turn);

    if (change === 'binding')
      fixture.channels.resetBinding(event.binding_id!, event.binding_epoch!);
    if (change === 'target') await fixture.channels.saveIntegration('discord', '', ['7'], '21');
    if (change === 'credential')
      await fixture.channels.saveIntegration('discord', 'rotated', ['7'], '20');
    if (change === 'disconnect') {
      await fixture.channels.disconnect(connection.id);
      await fixture.channels.connect(connection.id);
    }

    const late = continuation(turn, 'bot-result:late');

    fixture.channels.reserveContinuation(late.source_key!, turn);
    fixture.channels.reserveContinuation(result.source_key!, turn);

    const nested = continuation(result, 'bot-result:nested');

    fixture.channels.reserveContinuation(nested.source_key!, result);

    for (const pending of [result, late, nested]) {
      store(pending);
      await fixture.channels.completeTurn(pending);
      await finish(pending, 'Private old answer');
    }

    await fixture.channels.recover();

    expect(fixture.repository.listDeliveries()).toHaveLength(4);

    for (const delivery of fixture.repository.listDeliveries()) {
      expect(delivery).toMatchObject({
        connection_epoch: connection.epoch,
        binding_id: event.binding_id,
        binding_epoch: event.binding_epoch,
        state: 'cancelled',
        destination: { channel_key: '20', thread_key: '201' },
        parts: [],
      });
    }

    expect(fixture.send).not.toHaveBeenCalled();
  },
);

it('copies a cancelled web reservation without adopting its replacement target', async () => {
  const { turn } = await discordSource();
  const source = store({
    ...turn,
    id: 'web',
    source_kind: 'web',
    source_key: 'web',
    status: 'queued',
  });

  await fixture.channels.completeTurn(source);

  const original = fixture.repository.listDeliveries()[0];

  await fixture.channels.saveIntegration('discord', '', ['7'], '21');

  const result = continuation(source);

  fixture.channels.reserveContinuation(result.source_key!, source);
  store(result);
  await finish(result);

  expect(fixture.repository.listDeliveries()).toMatchObject([
    { id: original.id, state: 'cancelled' },
    {
      source_key: result.source_key,
      connection_epoch: original.connection_epoch,
      binding_id: original.binding_id,
      binding_epoch: original.binding_epoch,
      state: 'cancelled',
      destination: { channel_key: '20', thread_key: '201' },
      parts: [],
    },
  ]);
  expect(fixture.send).not.toHaveBeenCalled();
});

it('recovers a missed continuation completion after restart using its source key, without replaying Pi', async () => {
  const { turn } = await discordSource();
  const result = continuation(turn);

  fixture.channels.reserveContinuation(result.source_key!, turn);
  await finish(turn, 'Delegated');

  const channels = await restartChannels();
  const bySource = vi.spyOn(fixture.sessions, 'turnBySource');

  await channels.recover();

  expect(
    channels.listDeliveries().find((delivery) => delivery.source_key === result.source_key)?.state,
  ).toBe('awaiting_continuation');

  const completed = store({ ...result, status: 'completed', result: 'Recovered final answer' });
  const submitted = fixture.submitTurn.mock.calls.length;
  const opened = fixture.open.mock.calls.length;

  await channels.start();
  await channels.tick();

  expect(bySource).toHaveBeenCalledWith(result.source_key);
  expect(fixture.send.mock.calls.at(-1)?.[0]).toMatchObject({
    delivery: { source_key: result.source_key, destination: { thread_key: '201' } },
    part: { text: 'Recovered final answer' },
  });

  await channels.completeTurn(completed);
  channels.reserveContinuation(result.source_key!, turn);
  await channels.recover();
  await channels.tick();

  expect(fixture.send).toHaveBeenCalledTimes(2);
  expect(fixture.submitTurn).toHaveBeenCalledTimes(submitted);
  expect(fixture.open).toHaveBeenCalledTimes(opened);
});

it('cancels a continuation that disappears after its durable turn was observed', async () => {
  const { turn } = await discordSource();
  const result = store(continuation(turn));

  fixture.channels.reserveContinuation(result.source_key!, turn);
  await finish(turn, 'Delegated');
  await fixture.channels.completeTurn(result);
  fixture.sources.delete(result.source_key!);
  fixture.turns.delete(result.id);
  await fixture.channels.recover();
  await finish(result);

  expect(
    fixture.repository
      .listDeliveries()
      .find((delivery) => delivery.source_key === result.source_key),
  ).toMatchObject({
    state: 'cancelled',
    error: 'turn_missing',
    parts: [],
  });
  expect(fixture.send).toHaveBeenCalledTimes(1);
});

it('rechecks a continuation route revoked during source-key recovery', async () => {
  const { turn } = await discordSource();
  const result = continuation(turn);

  fixture.channels.reserveContinuation(result.source_key!, turn);
  await finish(turn, 'Delegated');
  fixture.send.mockClear();

  const gate = deferred<CompletedChannelTurn>();

  vi.spyOn(fixture.sessions, 'turnBySource').mockReturnValueOnce(gate.promise);

  const recovering = fixture.channels.recover();

  await expect.poll(() => fixture.sessions.turnBySource).toHaveBeenCalledWith(result.source_key);

  await fixture.channels.saveIntegration('discord', '', ['7'], '21');
  gate.resolve({ ...result, status: 'completed', result: 'Private answer' });
  await recovering;
  await fixture.channels.tick();

  expect(
    fixture.repository
      .listDeliveries()
      .find((delivery) => delivery.source_key === result.source_key),
  ).toMatchObject({
    state: 'cancelled',
    destination: { thread_key: '201' },
    parts: [],
  });
  expect(fixture.send).not.toHaveBeenCalled();
});

it('retains an ambiguous continuation send without retrying on duplicate callbacks or recovery', async () => {
  const { turn } = await discordSource();
  const result = continuation(turn);

  fixture.channels.reserveContinuation(result.source_key!, turn);
  await finish(turn, 'Delegated');
  fixture.send.mockResolvedValueOnce({ state: 'uncertain', error: 'transport_failure' });
  store(result);

  const completed = await finish(result);

  fixture.channels.reserveContinuation(result.source_key!, turn);
  await fixture.channels.completeTurn(completed);
  await fixture.channels.recover();
  await fixture.channels.tick();

  expect(
    fixture.repository
      .listDeliveries()
      .find((delivery) => delivery.source_key === result.source_key),
  ).toMatchObject({
    state: 'uncertain',
    parts: [{ attempts: 1 }],
  });
  expect(fixture.send).toHaveBeenCalledTimes(2);
});
