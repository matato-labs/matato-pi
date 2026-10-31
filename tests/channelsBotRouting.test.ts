import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { channelEvent, channelsFixture, deferred } from './channelsFixture.js';
import type { CompletedChannelTurn, SessionContext } from '../src/channel/types.js';

let fixture: ReturnType<typeof channelsFixture>;

beforeEach(() => {
  fixture = channelsFixture();
});

afterEach(async () => {
  await fixture.close();
});

function completed(sessionId: string, kind = 'web', id = kind): CompletedChannelTurn {
  return {
    id,
    session_id: sessionId,
    source_kind: kind,
    status: 'completed',
    result: {
      role: 'assistant',
      content: [
        { type: 'thinking', text: 'private' },
        { type: 'text', text: kind },
      ],
    },
  };
}

it('provisions separate bots and target bindings at setup without opening a runtime', async () => {
  const telegram = await fixture.channels.saveIntegration('telegram', 'token', ['7'], '-9');
  const discord = await fixture.channels.saveIntegration('discord', 'token', ['7'], '20');

  expect(telegram.agent_id).not.toBeNull();
  expect(discord.agent_id).not.toBe(telegram.agent_id);
  expect(fixture.provisionBot.mock.calls.map(([provider]) => provider)).toEqual([
    'telegram',
    'discord',
  ]);
  expect(
    fixture.channels
      .listBindings()
      .map((binding) => [binding.channel_key, binding.thread_key, binding.session_id]),
  ).toEqual([
    ['-9', '', `bot${telegram.agent_id}`],
    ['20', '', `bot${discord.agent_id}`],
  ]);
  expect(fixture.open).not.toHaveBeenCalled();
  expect(
    (await fixture.channels.messageDestinations()).map((destination) => destination.channel_key),
  ).toEqual(['-9', '20']);
});

it('preserves the bot and shared session across setup and deduplicates completions across binding replacement', async () => {
  const initial = await fixture.channels.saveIntegration('telegram', 'token', ['7'], '-9');
  const binding = fixture.channels.listBindings(initial.id)[0];
  const turn = completed(binding.session_id!);

  await fixture.channels.completeTurn({ ...turn, status: 'queued', result: null });
  await fixture.channels.completeTurn(turn);

  const saved = await fixture.channels.saveIntegration('telegram', '', ['7', '8'], '-10');
  const current = fixture.channels.listBindings(saved.id).find((item) => item.state === 'active')!;

  expect(saved.agent_id).toBe(initial.agent_id);
  expect(current.session_id).toBe(binding.session_id);
  expect(current.channel_key).toBe('-10');
  expect(fixture.provisionBot).toHaveBeenCalledTimes(1);

  await fixture.channels.completeTurn(turn);

  const fresh = completed(current.session_id!, 'automation');

  await fixture.channels.completeTurn({ ...fresh, status: 'queued', result: null });
  await fixture.channels.completeTurn(fresh);
  await fixture.channels.flush();

  const replies = fixture.repository
    .listDeliveries()
    .filter((delivery) => delivery.purpose === 'reply');

  expect(replies).toHaveLength(2);
  expect(replies[0]).toMatchObject({ state: 'cancelled', destination: { channel_key: '-9' } });
  expect(replies[1]).toMatchObject({ state: 'sent', destination: { channel_key: '-10' } });
});

it('restores the same target session if startup recovers an interrupted setup', async () => {
  const connection = await fixture.channels.saveIntegration('telegram', 'token', ['7'], '-9');
  const initial = fixture.channels.listBindings(connection.id)[0];

  fixture.repository.updateBinding(initial.id, { state: 'retired' });
  await fixture.channels.start();

  const active = fixture.channels
    .listBindings(connection.id)
    .filter((binding) => binding.state === 'active');

  expect(active).toHaveLength(1);
  expect(active[0]).toMatchObject({
    channel_key: '-9',
    thread_key: '',
    session_id: initial.session_id,
  });
  expect(fixture.provisionBot).toHaveBeenCalledTimes(1);
  expect(fixture.open).not.toHaveBeenCalled();
});

it('rejects invalid targets before revoking credentials or creating a bot', async () => {
  await expect(fixture.channels.saveIntegration('telegram', 'token', ['7'], '')).rejects.toThrow(
    'invalid_target_channel',
  );
  await expect(fixture.channels.saveIntegration('discord', 'token', ['7'], '*')).rejects.toThrow(
    'invalid_target_channel',
  );
  expect(fixture.provisionBot).not.toHaveBeenCalled();
  expect(fixture.secrets.size).toBe(0);

  const connection = await fixture.channels.saveIntegration('telegram', 'token', ['7'], '-9');

  await expect(
    fixture.channels.saveIntegration('telegram', 'changed', ['7'], 'bad'),
  ).rejects.toThrow('invalid_target_channel');
  expect(fixture.channels.status(connection.id)).toEqual(connection);
  expect(fixture.secrets.get(connection.secret_ref)).toBe('token');
});

it('admits only target chat senders onto one shared Telegram session', async () => {
  const connection = await fixture.channels.saveIntegration('telegram', 'token', ['7', '8'], '-9');
  const first = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('first'),
  );
  const second = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('second', { actor_key: '8' }),
  );

  expect(second.binding_id).toBe(first.binding_id);
  await expect(
    fixture.channels.receiveEvent(
      connection.id,
      connection.epoch,
      channelEvent('other', { channel_key: '-10' }),
    ),
  ).rejects.toThrow('forbidden_or_stale');
  await expect(
    fixture.channels.receiveEvent(
      connection.id,
      connection.epoch,
      channelEvent('denied', { actor_key: '9' }),
    ),
  ).rejects.toThrow('forbidden_or_stale');

  await fixture.channels.flush();

  const sessionId = fixture.repository.getBinding(first.binding_id!)!.session_id;

  expect(fixture.submitTurn.mock.calls.map(([id]) => id)).toEqual([sessionId, sessionId]);
  expect(fixture.create).toHaveBeenCalledTimes(1);
});

it('routes channel actions and replies to their source threads, and other output only to the base target', async () => {
  const connection = await fixture.channels.saveIntegration('discord', 'token', ['7'], '20');
  const base = fixture.channels.listBindings(connection.id)[0];
  const context: SessionContext = {
    session_id: base.session_id!,
    agent_id: connection.agent_id,
    generation: 'generation',
  };
  const first = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('thread1', { channel_key: '20', guild_key: '10', thread_key: '30' }),
  );
  const second = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('thread2', { channel_key: '20', guild_key: '10', thread_key: '40' }),
  );

  await fixture.channels.flush();

  expect(fixture.channels.listBindings(connection.id).map((binding) => binding.session_id)).toEqual(
    [base.session_id, base.session_id, base.session_id],
  );

  for (const [event, thread] of [
    [first, '30'],
    [second, '40'],
  ] as const) {
    const current = fixture.repository.getEvent(event.id)!;

    fixture.activeTurns.set(context.session_id, {
      id: current.turn_id!,
      source_kind: 'channel',
      source_key: `channel:${event.id}`,
    });

    const action = await fixture.channels.performAction(context, {
      action: 'send',
      text: `action ${thread}`,
      request_key: thread,
    });

    expect(action).toHaveProperty('id');

    const delivery = fixture.repository
      .listDeliveries()
      .find((item) => item.purpose === 'action' && item.parts[0]?.text === `action ${thread}`)!;

    expect(delivery.destination.thread_key).toBe(thread);

    const turn = completed(context.session_id, 'channel', current.turn_id!);

    fixture.turns.set(current.turn_id!, turn);
    await fixture.channels.completeTurn(turn);
  }
  for (const kind of ['web', 'automation', 'bot_message']) {
    fixture.activeTurns.set(context.session_id, { id: kind, source_kind: kind, source_key: kind });

    expect(await fixture.channels.performAction(context, { action: 'status' })).toMatchObject({
      binding_id: base.id,
    });

    const turn = completed(context.session_id, kind);

    await fixture.channels.completeTurn({ ...turn, status: 'queued', result: null });
    await fixture.channels.completeTurn(turn);
    await fixture.channels.completeTurn(turn);
  }

  await fixture.channels.flush();

  const replies = fixture.repository
    .listDeliveries()
    .filter((delivery) => delivery.purpose === 'reply');

  expect(replies.map((delivery) => [delivery.source_key, delivery.destination.thread_key])).toEqual(
    expect.arrayContaining([
      ['turn:web', ''],
      ['turn:automation', ''],
      ['turn:bot_message', ''],
      [`turn:${fixture.repository.getEvent(first.id)!.turn_id}`, '30'],
      [`turn:${fixture.repository.getEvent(second.id)!.turn_id}`, '40'],
    ]),
  );
  expect(replies).toHaveLength(5);
  expect(JSON.stringify(replies)).not.toContain('private');
});

it('does not fall back to the default destination for stale or missing channel-turn sources', async () => {
  const connection = await fixture.channels.saveIntegration('discord', 'token', ['7'], '20');
  const base = fixture.channels.listBindings(connection.id)[0];

  await fixture.sessions.open(base.session_id!);

  const context: SessionContext = {
    session_id: base.session_id!,
    agent_id: connection.agent_id,
    generation: 'generation',
  };

  fixture.activeTurns.set(context.session_id, {
    id: 'missing',
    source_kind: 'channel',
    source_key: 'channel:999',
  });

  await expect(
    fixture.channels.performAction(context, { action: 'send', text: 'No fallback' }),
  ).rejects.toThrow('forbidden_or_stale');

  const event = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('source', { channel_key: '20', guild_key: '10', thread_key: '30' }),
  );

  await fixture.channels.flush();
  fixture.channels.resetBinding(event.binding_id!, event.binding_epoch!);

  await expect(
    fixture.channels.performAction(context, { action: 'send', text: 'No stale route' }),
  ).rejects.toThrow('forbidden_or_stale');
  expect(
    fixture.repository.listDeliveries().filter((delivery) => delivery.purpose === 'action'),
  ).toHaveLength(0);
});

it('does not route unrelated, unfinished, or revoked completions', async () => {
  const connection = await fixture.channels.saveIntegration('telegram', 'token', ['7'], '-9');
  const sessionId = fixture.channels.listBindings(connection.id)[0].session_id!;

  await fixture.channels.completeTurn(completed('unrelated'));
  await fixture.channels.completeTurn({ ...completed(sessionId), status: 'running' });
  await fixture.channels.completeTurn({
    ...completed(sessionId),
    result: { role: 'toolResult', content: 'private' },
  });
  await fixture.channels.completeTurn({ ...completed(sessionId), result: null });

  expect(fixture.repository.listDeliveries()).toHaveLength(0);

  await fixture.channels.completeTurn({ ...completed(sessionId), status: 'queued', result: null });
  fixture.secrets.delete(connection.secret_ref);
  await fixture.channels.completeTurn(completed(sessionId));
  await fixture.channels.flush();

  expect(fixture.send).not.toHaveBeenCalled();
  expect(fixture.repository.listDeliveries()).toMatchObject([{ state: 'cancelled' }]);
});

it('does not delete a bot session when startup loses its route before binding the shared session', async () => {
  const connection = await fixture.online();
  const gate = deferred<void>();
  const remove = vi.spyOn(fixture.sessions, 'delete');

  fixture.open.mockReturnValueOnce(gate.promise);

  const event = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent(),
  );

  await fixture.channels.tick();
  await new Promise<void>((resolve) => setImmediate(resolve));

  expect(fixture.repository.getEvent(event.id)?.admission_session_id).toBe(
    `bot${connection.agent_id}`,
  );

  fixture.channels.resetBinding(event.binding_id!, event.binding_epoch!);
  gate.resolve();
  await fixture.channels.flush();

  expect(fixture.repository.getEvent(event.id)?.state).toBe('cancelled');
  expect(remove).not.toHaveBeenCalled();
  expect(fixture.submitTurn).not.toHaveBeenCalled();
});

it('stops pending work across threads of the same shared bot session', async () => {
  const connection = await fixture.channels.saveIntegration('discord', 'token', ['7'], '20');
  const sessionId = fixture.channels.listBindings(connection.id)[0].session_id!;
  const stop = vi.spyOn(fixture.sessions, 'stop');
  const first = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('first', { channel_key: '20', guild_key: '10', thread_key: '30' }),
  );
  const second = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('second', { channel_key: '20', guild_key: '10', thread_key: '40' }),
  );

  await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('stop', { channel_key: '20', guild_key: '10', thread_key: '40', text: '/stop' }),
  );
  await fixture.channels.flush();

  expect(fixture.repository.getEvent(first.id)?.state).toBe('cancelled');
  expect(fixture.repository.getEvent(second.id)?.state).toBe('cancelled');
  expect(stop).toHaveBeenCalledWith(sessionId);
  expect(fixture.submitTurn).not.toHaveBeenCalled();
});

it('keeps /new and /reset on the shared bot session without dropping history', async () => {
  const connection = await fixture.channels.saveIntegration('telegram', 'token', ['7'], '-9');
  const initial = fixture.channels.listBindings(connection.id)[0];

  for (const command of ['/new', '/reset']) {
    await fixture.channels.receiveEvent(
      connection.id,
      connection.epoch,
      channelEvent(command, { text: command }),
    );
  }

  await fixture.channels.flush();

  expect(fixture.channels.listBindings(connection.id)).toEqual([initial]);
  expect(fixture.create).toHaveBeenCalledTimes(1);
  expect(fixture.repository.listDeliveries().map((delivery) => delivery.parts[0].text)).toEqual([
    expect.stringContaining('History is preserved'),
    expect.stringContaining('History is preserved'),
  ]);
});
