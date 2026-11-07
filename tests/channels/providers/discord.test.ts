import { describe, expect, it, vi } from 'vitest';

import { createDiscordProvider, normalizeDiscord } from '../../../src/channel/discord/index.ts';
import type { DiscordFetch } from '../../../src/channel/discord/index.ts';
import { connection, delivery, json, part } from './fixtures.ts';

function provider(fetch: DiscordFetch) {
  return createDiscordProvider({
    fetch,
    socket: () => {
      throw new Error('offline');
    },
    findThread: () => undefined,
  });
}

const signal = new AbortController().signal;

function input(operation = 'send', payload = {}) {
  return {
    connection: connection(),
    token: 'secret',
    delivery: delivery(operation),
    part: part(payload),
    signal,
  };
}

function message(channel = '20', guild = '10') {
  return normalizeDiscord({
    name: 'MESSAGE_CREATE',
    data: {
      id: '30',
      channel_id: channel,
      guild_id: guild,
      author: { id: '7' },
      mentions: [{ id: '99' }],
      content: '<@99> hello',
    },
  })!;
}

describe('Discord REST and routing', () => {
  it('verifies bots only and returns no raw transport details', async () => {
    const fetch = vi
      .fn<DiscordFetch>()
      .mockResolvedValueOnce(json({ id: '99', bot: true, username: 'bot' }))
      .mockRejectedValueOnce(new Error('secret'));
    const adapter = provider(fetch);

    expect(await adapter.verify('secret')).toEqual({ id: '99', name: 'bot' });
    expect(fetch.mock.calls[0]?.[0]).toBe('https://discord.com/api/v10/users/@me');
    await expect(adapter.verify('secret')).rejects.toThrow('identity_verification_failed');
  });

  it('targets exact snapshotted threads, disables mentions, and never retries uncertainty', async () => {
    const fetch = vi
      .fn<DiscordFetch>()
      .mockResolvedValueOnce(json({ id: '900' }))
      .mockResolvedValueOnce(json({ retry_after: 1.25 }, 429))
      .mockResolvedValueOnce(new Response('secret', { status: 503 }));
    const adapter = provider(fetch);

    expect(await adapter.send(input())).toEqual({ state: 'sent', messageKey: '900' });
    expect(fetch.mock.calls[0]?.[0]).toBe('https://discord.com/api/v10/channels/30/messages');
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1].body))).toEqual({
      content: 'hello',
      allowed_mentions: { parse: [] },
    });
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      redirect: 'error',
      headers: { authorization: 'Bot secret' },
    });
    expect(await adapter.send(input())).toEqual({ state: 'rateLimited', retryAfterMs: 1250 });
    expect(await adapter.send(input())).toEqual({ state: 'uncertain', error: 'http_status:503' });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('escapes reaction routes and rejects native actions, bad destinations and oversized messages', async () => {
    const fetch = vi.fn<DiscordFetch>().mockResolvedValue(new Response(null, { status: 204 }));
    const adapter = provider(fetch);

    expect(
      await adapter.send(input('reaction_add', { emoji: 'name:444', external_message_key: '333' })),
    ).toEqual({
      state: 'sent',
      messageKey: '333',
    });
    expect(fetch.mock.calls[0]?.[0]).toBe(
      'https://discord.com/api/v10/channels/30/messages/333/reactions/name%3A444/@me',
    );
    expect(await adapter.send(input('pin'))).toMatchObject({ state: 'rejected' });
    expect(
      await adapter.send({ ...input(), delivery: delivery('send', { channel_key: '../users' }) }),
    ).toMatchObject({
      error: 'invalid_destination',
    });
    expect(await adapter.send(input('send', { text: 'a'.repeat(2001) }))).toMatchObject({
      error: 'message_too_long',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('Discord conversation routing', () => {
  it('creates deterministic threads only after exact lookup, and reconciles a create race', async () => {
    const fetch = vi
      .fn<DiscordFetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 400 }))
      .mockResolvedValueOnce(json({ id: '30', parent_id: '20', guild_id: '10', type: 11 }));
    const request = {
      ...input('create_thread', { external_message_key: '30', name: 'Conversation' }),
      delivery: delivery('create_thread', { channel_key: '20', guild_key: '10', thread_key: '' }),
    };

    expect(await provider(fetch).ensureConversation(request)).toEqual({
      state: 'sent',
      messageKey: '30',
    });
    expect(
      fetch.mock.calls.map(([url, options]) => [options.method, new URL(url).pathname]),
    ).toEqual([
      ['GET', '/api/v10/channels/30'],
      ['POST', '/api/v10/channels/20/messages/30/threads'],
      ['GET', '/api/v10/channels/30'],
    ]);

    fetch
      .mockClear()
      .mockResolvedValueOnce(json({ id: '30', parent_id: '666', guild_id: '10', type: 11 }));

    expect(await provider(fetch).ensureConversation(request)).toMatchObject({
      state: 'uncertain',
      error: 'invalid_thread_receipt',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reconciles interrupted creation with GET only and rejects nested threads before HTTP', async () => {
    const fetch = vi
      .fn<DiscordFetch>()
      .mockResolvedValue(json({ id: '30', parent_id: '20', guild_id: '10', type: 11 }));
    const adapter = provider(fetch);
    const request = {
      ...input('create_thread', { external_message_key: '30', name: 'Conversation' }),
      delivery: delivery('create_thread', { channel_key: '20', guild_key: '10' }),
    };

    expect(await adapter.ensureConversation(request)).toMatchObject({ state: 'sent' });
    expect(
      await adapter.ensureConversation({ ...request, delivery: delivery('create_thread') }),
    ).toMatchObject({
      error: 'nested_thread',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('routes mentions to new/public or existing threads, shares active threads, and leaves DMs per sender', async () => {
    const fetch = vi
      .fn<DiscordFetch>()
      .mockResolvedValueOnce(json({ id: '20', guild_id: '10', type: 0 }))
      .mockResolvedValueOnce(json({ id: '50', parent_id: '20', guild_id: '10', type: 11 }));
    const adapter = createDiscordProvider({
      fetch,
      socket: () => {
        throw new Error('offline');
      },
      findThread: (_id, guild, thread) =>
        guild === '10' && thread === '60' ? { channel_key: '20', thread_key: '60' } : undefined,
    });

    expect(await adapter.prepare(connection(), 'token', message())).toMatchObject({
      channel_key: '20',
      thread_key: '30',
      conversation_start: true,
    });
    expect(await adapter.prepare(connection(), 'token', message('50'))).toMatchObject({
      channel_key: '20',
      thread_key: '50',
      conversation_start: false,
    });
    expect(
      await adapter.prepare(connection(), 'token', {
        ...message('60'),
        metadata: { mentions: [] },
      }),
    ).toMatchObject({ thread_key: '60' });
    expect(await adapter.prepare(connection(), 'token', message('20', ''))).toMatchObject({
      channel_key: '20',
      thread_key: '',
      actor_key: '7',
    });
    await expect(
      adapter.prepare(connection(), 'token', { ...message(), metadata: { mentions: [] } }),
    ).rejects.toThrow('mention_required');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('Discord uploads and event validation', () => {
  it('uploads only reader-admitted bytes with its derived filename, and fences cancelled requests', async () => {
    const fetch = vi.fn<DiscordFetch>().mockResolvedValue(json({ id: '999' }));
    const readArtifact = vi.fn(async () => ({
      data: new TextEncoder().encode('GIF89a-fixture'),
      filename: 'admitted.gif',
      contentType: 'image/gif',
    }));
    const adapter = createDiscordProvider({
      fetch,
      readArtifact,
      findThread: () => undefined,
      socket: () => {
        throw new Error('offline');
      },
    });
    const request = input('upload', {
      artifact: { id: 'admitted', filename: '../../evil' },
      text: 'animation',
    });

    expect(await adapter.send(request)).toMatchObject({ state: 'sent' });

    const form = fetch.mock.calls[0]?.[1].body as FormData;

    expect(JSON.parse(String(form.get('payload_json')))).toMatchObject({
      attachments: [{ id: 0, filename: 'admitted.gif' }],
    });

    const file = form.get('files[0]') as File;

    expect(await file.text()).toBe('GIF89a-fixture');
    expect(file.name).toBe('admitted.gif');

    const abort = new AbortController();

    abort.abort();

    expect(await adapter.send({ ...input(), signal: abort.signal })).toMatchObject({
      state: 'uncertain',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('bounds provider receipt bodies and never accepts malformed success as delivered', async () => {
    const fetch = vi
      .fn<DiscordFetch>()
      .mockResolvedValueOnce(new Response('x'.repeat(2_000_001)))
      .mockResolvedValueOnce(json({ id: 'not-a-snowflake' }))
      .mockResolvedValueOnce(new Response('private detail', { status: 403 }));
    const adapter = provider(fetch);

    expect(await adapter.send(input())).toMatchObject({ state: 'uncertain' });
    expect(await adapter.send(input())).toMatchObject({ error: 'invalid_provider_receipt' });
    expect(await adapter.send(input())).toEqual({
      state: 'rejected',
      error: 'missing_access_or_permissions',
    });
  });

  it('normalizes provider identities, stable create deduplication, and token-free interactions', () => {
    const event = {
      name: 'MESSAGE_CREATE' as const,
      data: { id: '30', channel_id: '20', author: { id: '7' }, content: 'hello' },
    };

    expect(normalizeDiscord(event, 's:1')?.event_key).toBe(
      normalizeDiscord(event, 'new:3')?.event_key,
    );
    expect(
      normalizeDiscord({ ...event, data: { ...event.data, author: { id: '7', bot: true } } }),
    ).toBeNull();
    expect(normalizeDiscord({ ...event, data: { ...event.data, webhook_id: '4' } })).toBeNull();

    const interaction = normalizeDiscord({
      name: 'INTERACTION_CREATE',
      data: {
        id: '1',
        channel_id: '2',
        type: 2,
        token: 'private',
        member: { user: { id: '3' } },
        data: { name: 'ask', options: [{ name: 'message', value: 'hi' }] },
      },
    });

    expect(interaction).toMatchObject({ actor_key: '3', text: '/ask message:"hi"' });
    expect(JSON.stringify(interaction)).not.toContain('private');
  });
});
