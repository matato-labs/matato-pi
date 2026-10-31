import { afterEach, expect, it, vi } from 'vitest';

import { createDiscordProvider, normalizeDiscord } from '../src/channel/discord/index.js';
import type { DiscordFetch } from '../src/channel/discord/index.js';
import { channelsFixture } from './channelsFixture.js';

let fixture: ReturnType<typeof channelsFixture> | undefined;

afterEach(async () => {
  await fixture?.close();
});

function message(id: string, channel: string, mention = true) {
  return normalizeDiscord({
    name: 'MESSAGE_CREATE',
    data: {
      id,
      channel_id: channel,
      guild_id: '10',
      author: { id: '7' },
      content: 'Question',
      mentions: mention ? [{ id: '123' }] : [],
    },
  })!;
}

it('authorizes actual Discord thread parents and sends channel replies to threads and UI output to the unique source thread', async () => {
  const setup = channelsFixture();

  fixture = setup;

  const fetch = vi.fn<DiscordFetch>(async (url, options) => {
    const path = new URL(url).pathname;

    if (path.endsWith('/users/@me')) return Response.json({ id: '123', bot: true });

    const channel = {
      '/api/v10/channels/20': { id: '20', guild_id: '10', type: 0 },
      '/api/v10/channels/30': { id: '30', guild_id: '10', parent_id: '20', type: 11 },
      '/api/v10/channels/40': { id: '40', guild_id: '10', parent_id: '999', type: 11 },
    };

    if (options.method === 'GET' && path in channel)
      return Response.json(channel[path as keyof typeof channel]);
    if (options.method === 'POST' && path.endsWith('/messages'))
      return Response.json({ id: '900' });
    if (['PUT', 'DELETE'].includes(options.method ?? ''))
      return new Response(null, { status: 204 });

    throw new Error('unexpected_test_request');
  });
  const provider = createDiscordProvider({
    fetch,
    socket: () => {
      throw new Error('offline_fixture');
    },
    findThread: (connectionId, guild, thread) =>
      setup.repository
        .listBindings(connectionId)
        .find(
          (binding) =>
            binding.state === 'active' &&
            binding.guild_key === guild &&
            binding.thread_key === thread,
        ),
  });

  setup.provider.verify = (token) => provider.verify(token);
  setup.provider.prepare = (connection, token, event) => provider.prepare(connection, token, event);
  setup.provider.send = (request) => provider.send(request);
  setup.provider.ensureConversation = (request) => provider.ensureConversation(request);

  const connection = await setup.channels.saveIntegration('discord', 'token', ['7'], '20');

  const first = await setup.channels.receiveEvent(
    connection.id,
    connection.epoch,
    message('30', '20'),
  );
  const second = await setup.channels.receiveEvent(
    connection.id,
    connection.epoch,
    message('31', '30', false),
  );

  await expect(
    setup.channels.receiveEvent(connection.id, connection.epoch, {
      ...message('denied', '40'),
      actor_key: '8',
    }),
  ).rejects.toThrow('forbidden_or_stale');
  expect(first.binding_id).toBe(second.binding_id);

  await setup.channels.flush();

  for (const event of setup.repository.listEvents()) {
    setup.turns.set(event.turn_id!, {
      id: event.turn_id!,
      status: 'completed',
      result: 'Thread reply',
    });
  }

  const sessionId = setup.repository.getBinding(first.binding_id!)!.session_id!;
  const turn = {
    id: 'web',
    session_id: sessionId,
    source_kind: 'web',
    status: 'queued',
    result: null,
  };

  await setup.channels.completeTurn(turn);
  await setup.channels.completeTurn({ ...turn, status: 'completed', result: 'UI reply' });

  const other = await setup.channels.receiveEvent(
    connection.id,
    connection.epoch,
    message('32', '40'),
  );

  expect(other.payload).toMatchObject({ channel_key: '999', thread_key: '40' });
  expect(other.binding_id).not.toBe(first.binding_id);
  await setup.channels.flush();
  await setup.channels.tick();

  const posts = fetch.mock.calls.filter(([, options]) => options.method === 'POST');

  expect(
    posts.filter(([url]) => new URL(url).pathname === '/api/v10/channels/30/messages'),
  ).toHaveLength(3);
  expect(
    posts.filter(([url]) => new URL(url).pathname === '/api/v10/channels/20/messages'),
  ).toHaveLength(0);
  expect(posts).toHaveLength(3);
  expect(setup.submitTurn.mock.calls.map(([id]) => id)).toEqual([sessionId, sessionId, sessionId]);
  expect(setup.repository.listEvents()).toHaveLength(3);
});
