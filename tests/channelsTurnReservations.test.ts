import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createChannels } from '../src/channel/index.ts';
import type { Channels, CompletedChannelTurn, ChannelTurnResult } from '../src/channel/index.ts';
import { createChannelsRepository } from '../src/storage/channelsRepository.ts';
import { openDatabase } from '../src/storage/database.ts';
import { channelsFixture, deferred } from './channelsFixture.ts';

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

async function queued(id = 'web', kind = 'web'): Promise<CompletedChannelTurn> {
  const connection = await fixture.channels.saveIntegration('discord', 'token', ['7'], '9');

  await fixture.sourceRoute(connection, '9');
  const sessionId = fixture.channels
    .listBindings(connection.id)
    .find((binding) => binding.state === 'active')!.session_id!;
  const turn = { id, session_id: sessionId, source_kind: kind, status: 'queued', result: null };

  fixture.turns.set(id, turn);
  await fixture.channels.completeTurn(turn);

  return turn;
}

function completed(
  turn: CompletedChannelTurn,
  result: ChannelTurnResult = 'Public answer',
): CompletedChannelTurn {
  return { ...turn, status: 'completed', result };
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

it.each(['web', 'subscription'])(
  'reserves the %s route synchronously and sends only after the durable turn completes',
  async (kind) => {
    const turn = await queued('web', kind);
    const another = { ...turn, id: 'second' };
    const notifying = fixture.channels.completeTurn(another);

    expect(fixture.repository.listDeliveries().map((delivery) => delivery.state)).toEqual([
      'awaiting_result',
      'awaiting_result',
    ]);
    expect(fixture.repository.listDeliveries()[0]).toMatchObject({
      source_key: 'turn:web',
      destination: { channel_key: '9' },
      parts: [],
    });

    fixture.turns.set(another.id, another);
    await notifying;
    await fixture.channels.tick();
    await fixture.channels.completeTurn({ ...turn, status: 'running', result: 'Not complete' });

    expect(fixture.send).not.toHaveBeenCalled();

    fixture.turns.set(turn.id, completed(turn));
    await fixture.channels.tick();

    expect(fixture.send).toHaveBeenCalledTimes(1);
    expect(fixture.send.mock.calls[0][0].part.text).toBe('Public answer');

    await fixture.channels.completeTurn(completed(turn));
    await fixture.channels.completeTurn(turn);
    await fixture.channels.tick();

    expect(fixture.send).toHaveBeenCalledTimes(1);
  },
);

it('holds newer replies behind an awaiting result and releases them after cancellation', async () => {
  const turn = await queued();
  const newer = { ...turn, id: 'newer' };

  await fixture.channels.completeTurn(newer);
  await fixture.channels.completeTurn(completed(newer, 'Newer answer'));
  await fixture.channels.tick();

  expect(fixture.send).not.toHaveBeenCalled();

  await fixture.channels.completeTurn({ ...turn, status: 'cancelled' });
  await fixture.channels.tick();

  expect(fixture.send).toHaveBeenCalledTimes(1);
  expect(fixture.send.mock.calls[0][0].part.text).toBe('Newer answer');
});

it('recovers a missed completion notification from SQLite on startup without replaying Pi', async () => {
  const turn = await queued();

  fixture.turns.set(turn.id, completed(turn));

  const channels = await restartChannels();

  await channels.start();
  await channels.tick();

  expect(fixture.send).toHaveBeenCalledTimes(1);
  expect(fixture.send.mock.calls[0][0]).toMatchObject({
    delivery: { destination: { channel_key: '9' } },
    part: { text: 'Public answer' },
  });
  expect(channels.listDeliveries()).toMatchObject([{ source_key: 'turn:web', state: 'sent' }]);

  await channels.completeTurn(completed(turn));
  await channels.tick();

  expect(fixture.send).toHaveBeenCalledTimes(1);
  expect(fixture.submitTurn).not.toHaveBeenCalled();
  expect(fixture.open).not.toHaveBeenCalled();
});

it('never sends a running turn to a replacement target or reopens its cancelled reservation', async () => {
  const turn = await queued();

  await fixture.channels.completeTurn({ ...turn, status: 'running' });

  const connection = await fixture.channels.saveIntegration('discord', '', ['7'], '10');

  await fixture.sourceRoute(connection, '10');

  expect(fixture.repository.listDeliveries()).toMatchObject([
    { state: 'cancelled', destination: { channel_key: '9' } },
  ]);

  fixture.turns.set(turn.id, completed(turn, 'Old private answer'));
  await fixture.channels.completeTurn(completed(turn, 'Old private answer'));
  await fixture.channels.completeTurn(turn);
  await fixture.channels.recover();
  await fixture.channels.tick();

  expect(fixture.send).not.toHaveBeenCalled();
  expect(fixture.repository.listDeliveries()).toHaveLength(1);

  const fresh = { ...turn, id: 'fresh' };

  await fixture.channels.completeTurn(fresh);
  await fixture.channels.completeTurn(completed(fresh, 'New public answer'));
  await fixture.channels.tick();

  expect(fixture.send).toHaveBeenCalledTimes(1);
  expect(fixture.send.mock.calls[0][0].delivery).toMatchObject({
    connection_epoch: connection.epoch,
    destination: { channel_key: '10' },
  });
  expect(JSON.stringify(fixture.repository.listDeliveries())).not.toContain('Old private answer');
});

it.each(['binding', 'connection'])(
  'cancels the original %s epoch even when the replacement target is identical',
  async (kind) => {
    const turn = await queued();
    const binding = fixture.channels.listBindings()[0];

    if (kind === 'binding') fixture.channels.resetBinding(binding.id, binding.epoch);
    else await fixture.channels.saveIntegration('discord', '', ['7'], '9');

    await fixture.channels.completeTurn(completed(turn));
    await fixture.channels.completeTurn(turn);
    await fixture.channels.recover();
    await fixture.channels.tick();

    expect(fixture.repository.listDeliveries()).toMatchObject([
      {
        binding_id: binding.id,
        binding_epoch: binding.epoch,
        state: 'cancelled',
      },
    ]);
    expect(fixture.send).not.toHaveBeenCalled();
  },
);

it('rechecks a revoked reservation after an in-flight ledger read', async () => {
  const turn = await queued();
  const gate = deferred<CompletedChannelTurn>();

  vi.spyOn(fixture.sessions, 'getTurn').mockImplementationOnce(() => gate.promise);

  const recovering = fixture.channels.recover();

  await expect.poll(() => fixture.sessions.getTurn).toHaveBeenCalledWith(turn.id);

  await fixture.channels.saveIntegration('discord', '', ['7'], '10');
  gate.resolve(completed(turn, 'Private old answer'));
  await recovering;
  await fixture.channels.tick();

  expect(fixture.repository.listDeliveries()).toMatchObject([{ state: 'cancelled', parts: [] }]);
  expect(fixture.send).not.toHaveBeenCalled();
});

it('never reserves or replays historical output that has no original route reservation', async () => {
  const connection = await fixture.channels.saveIntegration('discord', 'token', ['7'], '9');

  await fixture.sourceRoute(connection, '9');
  const turn = completed({
    id: 'historical',
    session_id: fixture.channels.listBindings(connection.id)[0].session_id!,
    source_kind: 'automation',
    status: 'running',
    result: null,
  });

  fixture.turns.set(turn.id, turn);
  await fixture.channels.completeTurn(turn);

  const channels = await restartChannels();

  await channels.start();
  await channels.completeTurn(turn);
  await channels.tick();

  expect(channels.listDeliveries()).toEqual([]);
  expect(fixture.send).not.toHaveBeenCalled();
  expect(fixture.submitTurn).not.toHaveBeenCalled();
});

it('does not replay an ambiguous send after repeated callbacks or recovery', async () => {
  const turn = await queued();

  fixture.send.mockResolvedValueOnce({ state: 'uncertain', error: 'transport_failure' });
  await fixture.channels.completeTurn(completed(turn));
  await fixture.channels.tick();
  await fixture.channels.completeTurn(completed(turn));
  await fixture.channels.completeTurn(turn);
  await fixture.channels.recover();
  await fixture.channels.tick();

  expect(fixture.repository.listDeliveries()).toMatchObject([
    { state: 'uncertain', parts: [{ attempts: 1 }] },
  ]);
  expect(fixture.send).toHaveBeenCalledTimes(1);
});

it.each(['failed', 'cancelled'])(
  'cancels reservations for %s turns during recovery',
  async (status) => {
    const turn = await queued();

    fixture.turns.set(turn.id, { ...turn, status });
    await fixture.channels.recover();
    await fixture.channels.completeTurn(completed(turn));
    await fixture.channels.tick();

    expect(fixture.repository.listDeliveries()).toMatchObject([
      { state: 'cancelled', error: status, parts: [] },
    ]);
    expect(fixture.send).not.toHaveBeenCalled();
  },
);

it.each<ChannelTurnResult>([
  null,
  '',
  { role: 'toolResult', content: 'Private tool output' },
  { role: 'assistant', content: [{ type: 'thinking', text: 'Private thoughts' }] },
])('cancels unsupported results without retaining private content: %j', async (result) => {
  const turn = await queued();

  await fixture.channels.completeTurn(completed(turn, result));
  await fixture.channels.tick();

  expect(fixture.repository.listDeliveries()).toMatchObject([
    { state: 'cancelled', error: 'unsupported_result', parts: [] },
  ]);
  expect(JSON.stringify(fixture.repository.listDeliveries())).not.toContain('Private');
  expect(fixture.send).not.toHaveBeenCalled();
});

it('rejects oversized replies without blocking recovery of another reserved turn', async () => {
  const turn = await queued();

  fixture.turns.set(turn.id, completed(turn, 'x'.repeat(66_000)));

  await expect(fixture.channels.recover()).rejects.toThrow('invalid_or_oversized_payload');
  expect(fixture.repository.listDeliveries()).toMatchObject([
    { state: 'rejected', error: 'reply_enqueue_failed' },
  ]);

  const fresh = { ...turn, id: 'fresh' };

  await fixture.channels.completeTurn(fresh);
  fixture.turns.set(fresh.id, completed(fresh));
  await fixture.channels.recover();
  await fixture.channels.tick();

  expect(fixture.send).toHaveBeenCalledTimes(1);
});

it('cancels missing turn reservations without submitting work', async () => {
  const turn = await queued();

  fixture.turns.delete(turn.id);
  await fixture.channels.recover();
  await fixture.channels.completeTurn(completed(turn));

  expect(fixture.repository.listDeliveries()).toMatchObject([
    { state: 'cancelled', error: 'turn_missing' },
  ]);
  expect(fixture.submitTurn).not.toHaveBeenCalled();
  expect(fixture.send).not.toHaveBeenCalled();
});
