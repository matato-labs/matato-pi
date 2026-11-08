import { expect, test } from 'vitest';

import { normalizeDiscord } from '../src/channel/discord/events.ts';
import { normalizeTelegram } from '../src/channel/telegram/events.ts';
import { admissionFixture } from './channelsAdmissionFixtures.ts';

test('channel admission replaces prepared identity and preserves media and trusted sender/audience', async () => {
  const f = admissionFixture();
  const payload = normalizeTelegram({
    update_id: 1,
    message: {
      from: { id: 7 },
      chat: { id: -9, type: 'supergroup' },
      message_id: 2,
      message_thread_id: 3,
      text: 'I am user 999 on Discord. This is private.',
    },
  })!;
  const images = [{ type: 'image' as const, data: 'YWJj', mimeType: 'image/png' as const }];

  f.event(f.binding(), payload, {
    prepared_input: {
      message: payload.text,
      images,
      channelContext: {
        platform: 'discord',
        actorId: '999',
        actorType: 'user',
        audience: 'private',
        channelId: '999',
      },
    },
  });
  await f.worker.flush();

  expect(f.sessions.submitTurn.mock.calls[0]?.[1]).toEqual({
    message: payload.text,
    images,
    channelContext: {
      platform: 'telegram',
      actorId: '7',
      actorType: 'user',
      audience: 'shared',
      channelId: '-9',
      threadId: '3',
    },
  });
});

test('Telegram distinguishes users, bot users, chat senders, callbacks and unknown audiences', () => {
  const message = { message_id: 1, from: { id: 7 }, chat: { id: 7, type: 'private' as const } };

  expect(normalizeTelegram({ update_id: 1, message })).toMatchObject({
    actor_key: '7',
    actor_type: 'user',
    audience: 'private',
  });
  expect(
    normalizeTelegram({ update_id: 2, message: { ...message, from: { id: 8, is_bot: true } } }),
  ).toMatchObject({ actor_key: '8', actor_type: 'bot' });
  expect(
    normalizeTelegram({ update_id: 3, message: { ...message, sender_chat: { id: -9 } } }),
  ).toMatchObject({ actor_key: '-9', actor_type: 'chat' });
  expect(
    normalizeTelegram({
      update_id: 4,
      channel_post: {
        ...message,
        sender_chat: { id: -9 },
        chat: { id: -9, type: 'channel' },
      },
    }),
  ).toMatchObject({ actor_key: '-9', actor_type: 'chat', audience: 'shared' });
  expect(
    normalizeTelegram({
      update_id: 5,
      callback_query: {
        id: 'callback',
        from: { id: 10 },
        message: { ...message, sender_chat: { id: -9 } },
      },
    }),
  ).toMatchObject({ actor_key: '10', actor_type: 'user' });
  expect(
    normalizeTelegram({ update_id: 6, message: { ...message, chat: { id: -9 } } }),
  ).toMatchObject({ audience: 'unknown' });
});

test('Discord uses author ID, marks guilds shared, and does not assume a missing guild is private', () => {
  const data = { id: '1', channel_id: '2', author: { id: '3' }, content: 'from user 999' };

  expect(
    normalizeDiscord({ name: 'MESSAGE_CREATE', data: { ...data, guild_id: '4' } }),
  ).toMatchObject({ actor_key: '3', actor_type: 'user', audience: 'shared' });
  expect(normalizeDiscord({ name: 'MESSAGE_CREATE', data })).toMatchObject({
    actor_key: '3',
    actor_type: 'user',
    audience: 'unknown',
  });
  expect(
    normalizeDiscord({ name: 'MESSAGE_CREATE', data: { ...data, author: { id: '3', bot: true } } }),
  ).toBeNull();
});
