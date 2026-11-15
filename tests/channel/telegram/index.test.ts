import type { Snapshot } from '../../../src/shared/apiTypes.ts';
import {
  connectIntegration,
  conversationFor,
  outgoingMessages,
  telegramUpdate,
  test,
} from '../../support/channels/fixtures.ts';
import { containsReply } from '../../support/webSocket.ts';

test.concurrent('Telegram messages stream to the UI, reply once, and resume without replay after restart', async ({
  channelBed: bed,
  expect,
}) => {
  bed.pi.configure({ turns: [{ text: 'Visit Museum Island.' }] });
  const connection = await connectIntegration(bed);
  const session = await conversationFor(bed, connection);
  const events = await bed.events(session.id);
  await events.waitFor((frame) => frame.type === 'snapshot');
  const update = telegramUpdate();

  bed.provider.telegram.push(update, update);

  const answer = await events.waitFor((frame) => containsReply(frame, 'Visit Museum Island.'));
  expect(answer.type).toBe('change');
  await expect.poll(() => outgoingMessages(bed, 'telegram'), { timeout: 5000 }).toHaveLength(1);
  expect(outgoingMessages(bed, 'telegram')[0].body).toEqual({
    chat_id: '42',
    text: 'Visit Museum Island.',
  });
  await expect
    .poll(
      () =>
        bed.provider.requests
          .filter((request) => request.path === '/setMessageReaction')
          .map((request) => request.body.reaction),
      { timeout: 5000 },
    )
    .toContainEqual([{ type: 'emoji', emoji: '👍' }]);
  const prompts = bed.pi.commands().filter((command) => command.type === 'prompt');
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toMatchObject({
    message: expect.stringContaining(
      '"origin":"channel","channel":{"platform":"telegram","actorId":"42","actorType":"user","audience":"private","channelId":"42"}',
    ),
  });

  await bed.restart();
  bed.pi.configure({ turns: [{ text: 'Walk in Tiergarten.' }] });
  bed.provider.telegram.push(telegramUpdate(2, { text: 'What else?' }));

  await expect.poll(() => outgoingMessages(bed, 'telegram'), { timeout: 5000 }).toHaveLength(2);
  expect(outgoingMessages(bed, 'telegram')[1].body.text).toBe('Walk in Tiergarten.');
  expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(2);
  expect(
    bed.provider.requests
      .filter((request) => request.path === '/getUpdates')
      .map((request) => request.body.offset),
  ).toContain(2);
  expect(
    (await bed.json<Snapshot>(`/api/ui/sessions/${session.id}/snapshot`)).view.messages,
  ).toHaveLength(4);
}, 15_000);

test.concurrent('Telegram ignores unauthorized, malformed, edited, and attachment-only messages but admits caption text', async ({
  channelBed: bed,
  expect,
}) => {
  bed.pi.configure({ turns: [{ text: 'Authorized reply.' }] });
  await connectIntegration(bed);

  const attachment = {
    update_id: 5,
    message: {
      ...telegramUpdate(5, { text: undefined }).message,
      document: { file_id: 'ignored' },
    },
  };
  const caption = {
    update_id: 6,
    message: {
      ...telegramUpdate(6, { text: undefined, caption: 'Use this caption as text.' }).message,
      photo: [{ file_id: 'ignored-image' }],
    },
  };

  bed.provider.telegram.push(
    telegramUpdate(1, { from: { id: 99 } }),
    telegramUpdate(2, { sender_chat: { id: 99 } }),
    telegramUpdate(3, { message_id: undefined }),
    { update_id: 4, edited_message: telegramUpdate().message },
    attachment,
    caption,
  );

  // Rejected updates consume admission scans before the caption can reach Pi.
  await expect
    .poll(() => bed.pi.commands().filter((command) => command.type === 'prompt'), { timeout: 5000 })
    .toHaveLength(1);
  await expect.poll(() => outgoingMessages(bed, 'telegram'), { timeout: 5000 }).toHaveLength(1);
  expect(outgoingMessages(bed, 'telegram')[0].body.text).toBe('Authorized reply.');
  const prompts = bed.pi.commands().filter((command) => command.type === 'prompt');
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toMatchObject({
    message: expect.stringContaining('Use this caption as text.'),
  });
  expect(prompts[0]).not.toHaveProperty('images');
  expect(bed.provider.requests.some((request) => request.path === '/getFile')).toBe(false);
});

test.concurrent('Telegram forum replies preserve the topic and mark the audience as shared', async ({
  channelBed: bed,
  expect,
}) => {
  bed.pi.configure({ turns: [{ text: 'A reply for this topic.' }] });
  await connectIntegration(bed);

  bed.provider.telegram.push(
    telegramUpdate(1, {
      chat: { id: -100, type: 'supergroup' },
      message_thread_id: 7,
    }),
  );

  await expect.poll(() => outgoingMessages(bed, 'telegram'), { timeout: 5000 }).toHaveLength(1);
  expect(outgoingMessages(bed, 'telegram')[0].body).toEqual({
    chat_id: '-100',
    message_thread_id: '7',
    text: 'A reply for this topic.',
  });
  expect(bed.pi.commands().filter((command) => command.type === 'prompt')[0]).toMatchObject({
    message: expect.stringContaining('"audience":"shared","channelId":"-100","threadId":"7"'),
  });
});

test.concurrent('Telegram controls acknowledge callbacks without Pi and stop an active turn without deleting history', async ({
  channelBed: bed,
  expect,
}) => {
  bed.pi.configure({ turns: [{ hold: true }] });
  const connection = await connectIntegration(bed);
  const session = await conversationFor(bed, connection);
  const snapshotPath = `/api/ui/sessions/${session.id}/snapshot`;

  bed.provider.telegram.push(telegramUpdate(1, { text: '/help' }), {
    update_id: 2,
    callback_query: {
      id: 'status-query',
      from: { id: 42 },
      message: telegramUpdate().message,
      data: '/status',
    },
  });

  await expect.poll(() => outgoingMessages(bed, 'telegram'), { timeout: 5000 }).toHaveLength(2);
  expect(
    outgoingMessages(bed, 'telegram')
      .map((request) => request.body.text)
      .join('\n'),
  ).toContain('Route ');
  expect(
    bed.provider.requests.filter((request) => request.path === '/answerCallbackQuery'),
  ).toMatchObject([{ body: { callback_query_id: 'status-query' } }]);
  expect(bed.pi.records()).toEqual([]);

  bed.provider.telegram.push(telegramUpdate(3, { text: 'Keep working.' }));
  await expect
    .poll(async () => (await bed.json<Snapshot>(snapshotPath)).view.status, { timeout: 5000 })
    .toBe('working');
  bed.provider.telegram.push(telegramUpdate(4, { text: '/stop' }));

  await expect
    .poll(
      () =>
        outgoingMessages(bed, 'telegram')
          .map((request) => request.body.text)
          .join('\n'),
      { timeout: 5000 },
    )
    .toContain('History is preserved.');
  const { view } = await bed.json<Snapshot>(snapshotPath);
  expect(view.status).toBe('stopped');
  expect(view.messages.map((message) => message.role)).toEqual(['user']);
  expect(bed.pi.runningPids()).toEqual([]);
}, 15_000);
