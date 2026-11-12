import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { channelEvent, channelsFixture, deferred } from './channelsFixture.ts';
import type { CompletedChannelTurn, SessionContext } from '../src/channel/types.ts';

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

it('provisions separate bots without routes or a running runtime', async () => {
  const telegram = await fixture.channels.saveIntegration('telegram', 'token', ['7']);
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
  ).toEqual([]);
  expect(fixture.open).not.toHaveBeenCalled();
  expect(
    (await fixture.channels.messageDestinations()).map((destination) => destination.channel_key),
  ).toEqual([]);
});

it('preserves the bot and shared session across setup and deduplicates completions across binding replacement', async () => {
  const initial = await fixture.channels.saveIntegration('discord', 'token', ['7'], '9');

  await fixture.sourceRoute(initial, '9');
  const binding = fixture.channels.listBindings(initial.id)[0];
  const turn = completed(binding.session_id!);

  await fixture.channels.completeTurn({ ...turn, status: 'queued', result: null });
  await fixture.channels.completeTurn(turn);

  const saved = await fixture.channels.saveIntegration('discord', '', ['7', '8'], '10');

  await fixture.sourceRoute(saved, '10');
  const current = fixture.channels.listBindings(saved.id).find((item) => item.state === 'active')!;

  expect(saved.agent_id).toBe(initial.agent_id);
  expect(current.session_id).toBe(binding.session_id);
  expect(current.channel_key).toBe('10');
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
  expect(replies[0]).toMatchObject({ state: 'cancelled', destination: { channel_key: '9' } });
  expect(replies[1]).toMatchObject({ state: 'sent', destination: { channel_key: '10' } });
});

it('forwards standing-session automation results but never isolated run output', async () => {
  const connection = await fixture.channels.saveIntegration('telegram', 'token', ['7'], '9');

  await fixture.sourceRoute(connection, '9');

  const binding = fixture.channels.listBindings(connection.id)[0]!;
  const isolated = completed('isolatedRun0', 'automation', 'isolated');
  const delivered = completed(binding.session_id!, 'automation_result', 'result');

  for (const turn of [isolated, delivered]) {
    await fixture.channels.completeTurn({ ...turn, status: 'queued', result: null });
    await fixture.channels.completeTurn(turn);
    await fixture.channels.completeTurn(turn);
  }

  await fixture.channels.flush();

  expect(fixture.repository.listDeliveries()).toMatchObject([
    {
      source_key: 'turn:result',
      state: 'sent',
      destination: { channel_key: '9' },
      parts: [{ text: 'automation_result' }],
    },
  ]);
  expect(fixture.send).toHaveBeenCalledTimes(1);
});

it('does not recreate retired routes on startup', async () => {
  const connection = await fixture.channels.saveIntegration('discord', 'token', ['7'], '9');

  await fixture.sourceRoute(connection, '9');
  const initial = fixture.channels.listBindings(connection.id)[0];

  fixture.repository.updateBinding(initial.id, { state: 'retired' });
  await fixture.channels.start();

  const active = fixture.channels
    .listBindings(connection.id)
    .filter((binding) => binding.state === 'active');

  expect(active).toEqual([]);
  expect(fixture.repository.getBinding(initial.id)?.session_id).toBe(initial.session_id);
  expect(fixture.provisionBot).toHaveBeenCalledTimes(1);
  expect(fixture.open).not.toHaveBeenCalled();
});

it.each(['telegram', 'discord'] as const)(
  'rejects invalid %s sender lists before changing credentials',
  async (provider) => {
    const connection = await fixture.channels.saveIntegration(provider, 'token', ['7']);

    for (const ids of [[], [''], ['*'], ['7', '8*']]) {
      await expect(fixture.channels.saveIntegration(provider, 'replacement', ids)).rejects.toThrow(
        'invalid_allowlist',
      );
      expect(fixture.channels.status(connection.id)).toEqual(connection);
      expect(fixture.secrets.get(connection.secret_ref)).toBe('token');
    }
    expect(fixture.provisionBot).toHaveBeenCalledTimes(1);
  },
);

it.each(['telegram', 'discord'] as const)(
  'uses one %s source route shared by senders, but never broadcasts to other routes',
  async (provider) => {
    const connection = await fixture.channels.saveIntegration(provider, 'token', ['7', '8']);
    const sessionId = `bot${connection.agent_id}`;
    const beforeIngress = completed(sessionId, 'web', 'before-ingress');

    await fixture.channels.completeTurn({ ...beforeIngress, status: 'queued', result: null });
    await fixture.channels.completeTurn(beforeIngress);
    expect(fixture.repository.listDeliveries()).toEqual([]);

    for (const actor of ['7', '8'])
      await fixture.channels.receiveEvent(
        connection.id,
        connection.epoch,
        channelEvent(actor, { actor_key: actor, channel_key: '20' }),
      );
    await fixture.channels.flush();

    const turn = completed(sessionId);

    fixture.activeTurns.set(sessionId, { id: turn.id, source_kind: 'web', source_key: 'web' });
    await expect(
      fixture.channels.performAction(fixture.contexts.get(sessionId)!, { action: 'status' }),
    ).resolves.toMatchObject({ destination: { channel_key: '20' } });
    await fixture.channels.completeTurn({ ...turn, status: 'queued', result: null });
    await fixture.channels.completeTurn(turn);
    await fixture.channels.flush();
    expect(
      fixture.send.mock.calls.map(([request]) => request.delivery.destination.channel_key),
    ).toEqual(['20']);

    await fixture.channels.receiveEvent(
      connection.id,
      connection.epoch,
      channelEvent('other-route', { channel_key: '21' }),
    );
    await fixture.channels.flush();
    fixture.activeTurns.set(sessionId, { id: 'ambiguous', source_kind: 'web', source_key: 'web' });
    await expect(
      fixture.channels.performAction(fixture.contexts.get(sessionId)!, {
        action: 'send',
        text: 'No broadcast',
      }),
    ).rejects.toThrow('unbound_session');
    const ambiguous = completed(sessionId, 'web', 'ambiguous');

    await fixture.channels.completeTurn({ ...ambiguous, status: 'queued', result: null });
    await fixture.channels.completeTurn(ambiguous);
    await fixture.channels.flush();
    expect(fixture.send).toHaveBeenCalledTimes(1);
  },
);

it('admits allowed Telegram senders across chats and pins replies to separate source routes', async () => {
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

  expect(second.binding_id).not.toBe(first.binding_id);
  const other = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('other', { channel_key: '-10' }),
  );

  expect(other.binding_id).not.toBe(first.binding_id);
  expect(connection.config).toEqual({});
  expect(connection.allowed_destination_ids).toEqual([]);
  await expect(
    fixture.channels.receiveEvent(
      connection.id,
      connection.epoch,
      channelEvent('denied', { actor_key: '9' }),
    ),
  ).rejects.toThrow('forbidden_or_stale');

  await fixture.channels.flush();

  const sessionId = fixture.repository.getBinding(first.binding_id!)!.session_id;

  const otherSession = fixture.repository.getBinding(other.binding_id!)!.session_id!;

  expect(otherSession).toBe(sessionId);
  expect(fixture.submitTurn.mock.calls.map(([id]) => id)).toEqual(
    expect.arrayContaining([sessionId, sessionId, otherSession]),
  );
  expect(fixture.create).toHaveBeenCalledTimes(3);

  for (const event of [first, other]) {
    const current = fixture.repository.getEvent(event.id)!;
    const binding = fixture.repository.getBinding(event.binding_id!)!;
    const context = fixture.contexts.get(binding.session_id!)!;

    fixture.activeTurns.set(context.session_id, {
      id: current.turn_id!,
      source_kind: 'channel',
      source_key: `channel:${event.id}`,
    });
    await fixture.channels.performAction(context, { action: 'send', text: `Action ${event.id}` });
    const reply = completed(binding.session_id!, 'channel', current.turn_id!);

    fixture.turns.set(reply.id, reply);
    await fixture.channels.completeTurn(reply);
  }
  await fixture.channels.flush();

  const outgoing = fixture.repository
    .listDeliveries()
    .filter((delivery) => ['reply', 'action'].includes(delivery.purpose));

  for (const event of [first, other]) {
    const deliveries = outgoing.filter((delivery) => delivery.binding_id === event.binding_id);

    expect(
      deliveries.map((delivery) => ({
        state: delivery.state,
        chat: delivery.destination.channel_key,
      })),
    ).toEqual([
      { state: 'sent', chat: event.payload.channel_key },
      { state: 'sent', chat: event.payload.channel_key },
    ]);
  }

  const webTurn = completed(sessionId!, 'web');

  fixture.activeTurns.set(sessionId!, { id: webTurn.id, source_kind: 'web', source_key: 'web' });
  await expect(
    fixture.channels.performAction(fixture.contexts.get(sessionId!)!, {
      action: 'send',
      text: 'Ambiguous',
    }),
  ).rejects.toThrow('unbound_session');
  await fixture.channels.completeTurn({ ...webTurn, status: 'queued', result: null });
  await fixture.channels.completeTurn(webTurn);
  expect(
    fixture.repository.listDeliveries().some((delivery) => delivery.source_key === 'turn:web'),
  ).toBe(false);
});

it.each(['telegram', 'discord'] as const)('ignores supplied %s targets', async (provider) => {
  for (const target of ['', 'not-a-chat', '-9']) {
    const connection = await fixture.channels.saveIntegration(provider, 'token', ['7'], target);

    expect(connection.config).toEqual({});
    expect(connection.allowed_destination_ids).toEqual([]);
    expect(
      fixture.channels.listBindings(connection.id).filter((binding) => binding.state === 'active'),
    ).toEqual([]);
    await expect(
      fixture.channels.receiveEvent(
        connection.id,
        connection.epoch,
        channelEvent(`source:${connection.epoch}`, { channel_key: '-10' }),
      ),
    ).resolves.toMatchObject({ state: 'pending' });
  }
});

it.each(['telegram', 'discord'] as const)(
  'discards legacy %s target bindings and preserves the standing session',
  async (provider) => {
    const connection = await fixture.online(provider);
    const legacy = fixture.repository.insertBinding({
      connection_id: connection.id,
      channel_key: '-9',
      guild_key: '',
      thread_key: '',
      scope_key: 'target',
      session_id: `bot${connection.agent_id}`,
      state: 'active',
      epoch: connection.epoch,
    });

    fixture.repository.updateConnection(connection.id, {
      config: { target_channel_id: '-9', retained: true },
      allowed_destination_ids: ['-9'],
    });
    await fixture.channels.start();

    expect(fixture.repository.getBinding(legacy.id)?.state).toBe('retired');
    expect(fixture.channels.status(connection.id)?.config).toEqual({ retained: true });
    expect(fixture.channels.status(connection.id)?.allowed_destination_ids).toEqual([]);

    for (const chat of ['-9', '-10'])
      await fixture.channels.receiveEvent(
        connection.id,
        connection.epoch,
        channelEvent(chat, { channel_key: chat }),
      );
    await fixture.channels.flush();

    const bindings = fixture.channels
      .listBindings(connection.id)
      .filter((binding) => binding.state === 'active');

    expect(bindings).toHaveLength(2);
    expect(bindings.every((binding) => binding.id !== legacy.id)).toBe(true);
    expect(bindings.map((binding) => binding.session_id)).toEqual([
      legacy.session_id,
      legacy.session_id,
    ]);
    expect(
      (await fixture.channels.messageDestinations()).map((destination) => destination.channel_key),
    ).toEqual(['-9', '-10']);
  },
);

it('routes channel actions and replies to their source threads, and rejects ambiguous default output', async () => {
  const connection = await fixture.channels.saveIntegration('discord', 'token', ['7'], '20');

  await fixture.sourceRoute(connection, '20');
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
  for (const kind of ['web', 'automation', 'webhook', 'bot_message']) {
    fixture.activeTurns.set(context.session_id, { id: kind, source_kind: kind, source_key: kind });

    await expect(fixture.channels.performAction(context, { action: 'status' })).rejects.toThrow(
      'unbound_session',
    );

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
      [`turn:${fixture.repository.getEvent(first.id)!.turn_id}`, '30'],
      [`turn:${fixture.repository.getEvent(second.id)!.turn_id}`, '40'],
    ]),
  );
  expect(replies).toHaveLength(2);
  expect(JSON.stringify(replies)).not.toContain('private');
});

it.each(['automation', 'webhook'])(
  'pins a direct %s reply before another Discord thread becomes active',
  async (kind) => {
    const connection = await fixture.channels.saveIntegration('discord', 'token', ['7']);
    const binding = await fixture.sourceRoute(connection, '20');
    const turn = completed(binding.session_id!, kind);
    const queued = { ...turn, status: 'queued', result: null };

    fixture.turns.set(turn.id, queued);
    await fixture.channels.completeTurn(queued);
    expect(fixture.repository.listDeliveries()).toMatchObject([
      {
        source_key: `turn:${turn.id}`,
        state: 'awaiting_result',
        binding_id: binding.id,
        destination: { channel_key: '20', thread_key: '' },
      },
    ]);

    await fixture.channels.receiveEvent(
      connection.id,
      connection.epoch,
      channelEvent('other-thread', { channel_key: '20', guild_key: '10', thread_key: '202' }),
    );
    await fixture.channels.flush();
    fixture.turns.set(turn.id, turn);
    await fixture.channels.completeTurn(turn);
    await fixture.channels.completeTurn(turn);
    await fixture.channels.flush();

    expect(fixture.send.mock.calls.map(([request]) => request.delivery)).toMatchObject([
      {
        source_key: `turn:${turn.id}`,
        binding_id: binding.id,
        destination: { channel_key: '20', thread_key: '' },
        parts: [{ text: kind }],
      },
    ]);
  },
);

it('does not fall back to the default destination for stale or missing channel-turn sources', async () => {
  const connection = await fixture.channels.saveIntegration('discord', 'token', ['7'], '20');

  await fixture.sourceRoute(connection, '20');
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
  const connection = await fixture.channels.saveIntegration('discord', 'token', ['7'], '9');

  await fixture.sourceRoute(connection, '9');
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

  await fixture.sourceRoute(connection, '20');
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
  const connection = await fixture.channels.saveIntegration('discord', 'token', ['7'], '9');

  await fixture.sourceRoute(connection, '9');
  const initial = fixture.channels.listBindings(connection.id)[0];

  for (const command of ['/new', '/reset']) {
    await fixture.channels.receiveEvent(
      connection.id,
      connection.epoch,
      channelEvent(command, { text: command, channel_key: '9' }),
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
