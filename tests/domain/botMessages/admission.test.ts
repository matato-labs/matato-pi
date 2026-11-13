import type { BotListing, MessageReceipt, ThreadListing } from '../../support/bots/fixtures.ts';
import { createConversation, test } from '../../support/fixtures.ts';
import {
  botMessage,
  createBotPair,
  httpResults,
  promptsFor,
  snapshot,
  submitPrompt,
} from '../../support/bots/fixtures.ts';

test.concurrent('invalid delegation is atomic and receipts remain private to the sending session', async ({
  bed,
  expect,
}) => {
  const { sender, recipient } = await createBotPair(bed);
  const outsider = await createConversation(bed, { name: 'Unrelated bot' });
  bed.pi.configure({
    sessions: {
      [sender.session.id]: {
        turns: [
          {
            requests: [
              { path: '/api/internal/agents' },
              botMessage(sender),
              botMessage(recipient, { bot_ids: ['missing-bot'] }),
              botMessage(recipient, {
                bot_ids: [String(recipient.agent.id), recipient.agent.name],
              }),
              botMessage(recipient, { bot_ids: [String(recipient.agent.id), 'missing-bot'] }),
              botMessage(recipient, { in_my_folder: true }),
              botMessage(recipient, { message: '' }),
              { path: '/api/internal/bot-messages?wait_ms=1' },
              botMessage(recipient, { reply: 'none' }),
            ],
            text: 'Only valid work was admitted.',
          },
          { requests: [{ path: '/api/internal/threads' }], text: 'The owned receipt is visible.' },
        ],
      },
      [recipient.session.id]: { turns: [{ text: 'Valid research finished.' }] },
    },
  });

  await submitPrompt(bed, sender.session.id);

  await expect.poll(() => httpResults(bed, sender.session.id)).toHaveLength(9);
  const results = httpResults(bed, sender.session.id);
  expect(results.map((record) => record.status)).toEqual([
    200, 422, 422, 422, 422, 422, 422, 422, 200,
  ]);
  const roster = (results[0].body as { bots: Array<BotListing> }).bots;
  expect(roster.map((bot) => bot.id).sort()).toEqual(
    [String(recipient.agent.id), String(outsider.agent.id)].sort(),
  );
  const receipt = (results[8].body as { messages: Array<MessageReceipt> }).messages[0];
  await expect
    .poll(async () => (await snapshot(bed, recipient.session.id)).view.messages.at(-1), {
      timeout: 5000,
    })
    .toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'Valid research finished.' }],
    });
  await submitPrompt(bed, sender.session.id, 'Read my research receipt.');
  await expect.poll(() => httpResults(bed, sender.session.id)).toHaveLength(10);
  const own = httpResults(bed, sender.session.id)[9].body as { threads: Array<ThreadListing> };
  expect(own.threads.find((thread) => thread.id === recipient.session.id)!.messages).toMatchObject([
    { messageId: receipt.messageId, outcome: 'completed' },
  ]);
  expect(promptsFor(bed, recipient.session.id)).toHaveLength(1);
  bed.pi.configure({
    sessions: {
      [outsider.session.id]: {
        turns: [
          {
            requests: [
              { path: `/api/internal/bot-messages?id=${receipt.messageId}` },
              { path: '/api/internal/threads' },
              {
                path: `/api/internal/bot-messages?id=${receipt.messageId}`,
                headers: { 'x-matato-pi-session': sender.session.id },
              },
            ],
            text: 'Foreign receipts remain hidden.',
          },
        ],
      },
    },
  });

  await submitPrompt(bed, outsider.session.id, 'Try to read another bot receipt.');

  await expect.poll(() => httpResults(bed, outsider.session.id)).toHaveLength(3);
  const foreign = httpResults(bed, outsider.session.id);
  expect(foreign.map((record) => record.status)).toEqual([200, 200, 403]);
  expect(foreign[0].body).toEqual({ messages: [] });
  expect(
    (foreign[1].body as { threads: Array<ThreadListing> }).threads.map((thread) => thread.id),
  ).toEqual([outsider.session.id]);
  expect(promptsFor(bed, sender.session.id)).toHaveLength(2);
}, 15_000);
