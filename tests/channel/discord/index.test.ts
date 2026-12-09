import type { Snapshot } from '../../../src/shared/apiTypes.ts';
import {
  connectIntegration,
  conversationFor,
  discordMessage,
  outgoingMessages,
  test,
} from '../../support/channels/fixtures.ts';
import { containsReply } from '../../support/webSocket.ts';

test.concurrent('Discord creates a thread for a mention, streams the answer, and resumes without replaying it', async ({
  channelBed: bed,
  expect,
}) => {
  bed.pi.configure({ turns: [{ text: 'Visit Museum Island.' }] });
  const connection = await connectIntegration(bed, 'discord');
  const session = await conversationFor(bed, connection);
  const events = await bed.events(session.id);
  await events.waitFor((frame) => frame.type === 'snapshot');
  await expect
    .poll(() => bed.provider.discord.connections[0]?.identified, { timeout: 5000 })
    .toBe(true);
  const message = discordMessage();

  bed.provider.discord.dispatch('MESSAGE_CREATE', message);
  bed.provider.discord.dispatch('MESSAGE_CREATE', message);

  expect((await events.waitFor((frame) => containsReply(frame, 'Visit Museum Island.'))).type).toBe(
    'change',
  );
  await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(1);
  expect(outgoingMessages(bed, 'discord')[0]).toMatchObject({
    path: '/channels/500/messages',
    body: { content: 'Visit Museum Island.', allowed_mentions: { parse: [] } },
  });
  expect(
    bed.provider.requests.filter((request) => request.path.endsWith('/threads')),
  ).toMatchObject([{ path: '/channels/200/messages/500/threads' }]);
  expect(bed.pi.commands().filter((command) => command.type === 'prompt')[0]).toMatchObject({
    message: expect.stringContaining(
      '"audience":"shared","channelId":"200","guildId":"300","threadId":"500"',
    ),
  });

  await bed.restart();
  bed.pi.configure({ turns: [{ text: 'Walk in Tiergarten.' }] });
  await expect
    .poll(() => bed.provider.discord.connections.at(-1)?.resumed, { timeout: 5000 })
    .toBe(true);
  bed.provider.discord.dispatch('MESSAGE_CREATE', message);
  bed.provider.discord.dispatch(
    'MESSAGE_CREATE',
    discordMessage({ id: '501', channel_id: '500', content: 'What else?', mentions: [] }),
  );

  await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(2);
  expect(outgoingMessages(bed, 'discord')[1]).toMatchObject({
    path: '/channels/500/messages',
    body: { content: 'Walk in Tiergarten.' },
  });
  expect(bed.provider.requests.filter((request) => request.path.endsWith('/threads'))).toHaveLength(
    1,
  );
  expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(2);
  expect(
    (await bed.json<Snapshot>(`/api/ui/sessions/${session.id}/snapshot`)).view.messages,
  ).toHaveLength(4);
}, 15_000);

test.concurrent('Discord ignores unmentioned, unauthorized, bot, webhook, edit, and reaction events', async ({
  channelBed: bed,
  expect,
}) => {
  bed.pi.configure({ turns: [{ text: 'Authorized reply.' }] });
  await connectIntegration(bed, 'discord');
  await expect
    .poll(() => bed.provider.discord.connections[0]?.identified, { timeout: 5000 })
    .toBe(true);

  bed.provider.discord.dispatch(
    'MESSAGE_CREATE',
    discordMessage({ id: '501', mentions: [], content: 'Not a bot mention.' }),
  );
  bed.provider.discord.dispatch(
    'MESSAGE_CREATE',
    discordMessage({ id: '502', author: { id: '99' } }),
  );
  bed.provider.discord.dispatch(
    'MESSAGE_CREATE',
    discordMessage({ id: '503', author: { id: '42', bot: true } }),
  );
  bed.provider.discord.dispatch('MESSAGE_CREATE', discordMessage({ id: '504', webhook_id: '700' }));
  bed.provider.discord.dispatch('MESSAGE_UPDATE', discordMessage({ id: '505' }));
  bed.provider.discord.dispatch('MESSAGE_REACTION_ADD', {
    user_id: '42',
    channel_id: '200',
    guild_id: '300',
    message_id: '505',
    emoji: { name: '👍' },
  });
  bed.provider.discord.dispatch('MESSAGE_CREATE', discordMessage({ id: '506' }));

  await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 10_000 }).toHaveLength(1);
  expect(outgoingMessages(bed, 'discord')[0]).toMatchObject({
    path: '/channels/506/messages',
    body: { content: 'Authorized reply.' },
  });
  expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(1);
  expect(bed.provider.requests.filter((request) => request.path.endsWith('/threads'))).toHaveLength(
    1,
  );
}, 15_000);

test.concurrent('Discord direct messages ignore attachments and reply to text without asserting a private audience', async ({
  channelBed: bed,
  expect,
}) => {
  bed.pi.configure({ turns: [{ text: 'A direct reply.' }] });
  await connectIntegration(bed, 'discord');
  await expect
    .poll(() => bed.provider.discord.connections[0]?.identified, { timeout: 5000 })
    .toBe(true);

  bed.provider.discord.dispatch(
    'MESSAGE_CREATE',
    discordMessage({
      id: '499',
      guild_id: null,
      channel_id: '42',
      content: '',
      mentions: [],
      attachments: [{ id: '700', url: 'https://cdn.discordapp.com/attachments/42/499/file.png' }],
    }),
  );
  bed.provider.discord.dispatch(
    'MESSAGE_CREATE',
    discordMessage({
      guild_id: null,
      channel_id: '42',
      mentions: [],
      attachments: [{ id: '701', url: 'https://invalid.test/file' }],
    }),
  );

  await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(1);
  expect(outgoingMessages(bed, 'discord')[0]).toMatchObject({
    path: '/channels/42/messages',
    body: { content: 'A direct reply.' },
  });
  expect(bed.provider.requests.filter((request) => request.path.endsWith('/threads'))).toEqual([]);
  const prompts = bed.pi.commands().filter((command) => command.type === 'prompt');
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).not.toHaveProperty('images');
  expect(prompts[0]).toMatchObject({
    message: expect.stringContaining('"actorType":"user","audience":"unknown","channelId":"42"'),
  });
});
