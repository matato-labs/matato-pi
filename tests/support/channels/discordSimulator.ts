import { discordBotId, unsupportedRoute } from './providerTypes.ts';

import type { JsonObject, ProviderReply, ProviderRequest } from './providerTypes.ts';

export function createDiscordSimulator() {
  const channels = new Map<string, JsonObject>([
    ['200', { id: '200', type: 0, guild_id: '300', name: 'test-channel' }],
  ]);
  let messageId = 20000;

  function createThread(id: string, body: JsonObject): ProviderReply {
    if (channels.has(id)) return { status: 400, body: { message: 'Thread already exists' } };

    const thread = {
      id,
      parent_id: '200',
      guild_id: '300',
      type: 11,
      name: body.name ?? 'Test thread',
    };

    channels.set(id, thread);

    return { status: 201, body: thread };
  }

  function get(path: string): ProviderReply {
    if (path === '/users/@me')
      return { status: 200, body: { id: discordBotId, bot: true, username: 'test_bot' } };

    const match = /^\/channels\/([0-9]+)$/.exec(path);

    if (!match) return unsupportedRoute;

    const channel = channels.get(match[1]);

    return channel
      ? { status: 200, body: channel }
      : { status: 404, body: { code: 10003, message: 'Unknown Channel' } };
  }

  function post(path: string, body: JsonObject): ProviderReply {
    const thread = /^\/channels\/200\/messages\/([0-9]+)\/threads$/.exec(path);

    if (thread) return createThread(thread[1], body);

    const message = /^\/channels\/([0-9]+)\/messages$/.exec(path);

    if (!message) return unsupportedRoute;

    return {
      status: 200,
      body: {
        id: String(++messageId),
        channel_id: message[1],
        author: { id: discordBotId, bot: true, username: 'test_bot' },
        content: body.content ?? '',
      },
    };
  }

  return {
    handle({ method, path, body }: ProviderRequest): ProviderReply {
      if (method === 'GET') return get(path);
      if (method === 'POST') return post(path, body);
      if (!['PUT', 'DELETE'].includes(method)) return unsupportedRoute;
      if (!/^\/channels\/[0-9]+\/messages\/[0-9]+\/reactions\/[^/]+\/@me$/.test(path))
        return unsupportedRoute;

      return { status: 204, body: null };
    },
  };
}
