import type { MessageReceipt, ThreadListing } from '../../support/bots/fixtures.ts';
import { createConversation, test } from '../../support/fixtures.ts';
import {
  botMessage,
  createBotPair,
  httpResults,
  promptsFor,
  snapshot,
  submitPrompt,
} from '../../support/bots/fixtures.ts';
import type { MockTurn } from '../../support/pi/scenario.ts';

test.concurrent('nested delegation reports through its parent and rejects messages back to an ancestor', async ({
  bed,
  expect,
}) => {
  const { sender, recipient } = await createBotPair(bed);
  const specialist = await createConversation(bed, { name: 'Weather specialist' });
  bed.pi.configure({
    sessions: {
      [sender.session.id]: {
        turns: [
          { requests: [botMessage(recipient)], text: 'Research delegated.' },
          { requests: [{ path: '/api/internal/threads' }], text: 'The final itinerary is ready.' },
        ],
      },
      [recipient.session.id]: {
        turns: [
          {
            requests: [
              botMessage(sender),
              botMessage(specialist, { message: 'Check the weather.' }),
            ],
            text: 'Waiting for weather.',
          },
          { requests: [{ path: '/api/internal/threads' }], text: 'Museums and a dry walk.' },
        ],
      },
      [specialist.session.id]: { turns: [{ text: 'The weather is sunny.' }] },
    },
  });

  await submitPrompt(bed, sender.session.id);

  await expect
    .poll(async () => (await snapshot(bed, sender.session.id)).view.messages.at(-1), {
      timeout: 8000,
    })
    .toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'The final itinerary is ready.' }],
    });
  const middle = httpResults(bed, recipient.session.id);
  expect(middle.map((record) => record.status)).toEqual([422, 200, 200]);
  expect(middle[0].body).toMatchObject({ error: expect.stringContaining('ancestor') });
  const child = (middle[1].body as { messages: Array<MessageReceipt> }).messages[0];
  const { threads } = middle[2].body as { threads: Array<ThreadListing> };
  const completed = threads.find((thread) => thread.id === specialist.session.id)!.messages[0];
  expect(completed).toMatchObject({ messageId: child.messageId, outcome: 'completed' });
  expect(completed.result).toContain('The weather is sunny.');
  const parent = httpResults(bed, sender.session.id).at(-1)!.body as {
    threads: Array<ThreadListing>;
  };
  expect(
    parent.threads.find((thread) => thread.id === recipient.session.id)!.messages[0],
  ).toMatchObject({
    outcome: 'completed',
    result: expect.stringContaining('Museums and a dry walk.'),
  });
  expect(promptsFor(bed, sender.session.id)).toHaveLength(2);
  expect(promptsFor(bed, recipient.session.id)).toHaveLength(2);
  expect(promptsFor(bed, specialist.session.id)).toHaveLength(1);
  expect(promptsFor(bed, recipient.session.id)[1].message).toContain('"origin":"bot_result"');
  expect(promptsFor(bed, sender.session.id)[1].message).not.toContain('"origin":"web"');
}, 15_000);

const failures: Array<{ name: string; turn: MockTurn }> = [
  { name: 'rejects execution', turn: { error: 'Recipient refused this request.' } },
  { name: 'exits unexpectedly', turn: { exitCode: 3 } },
];

test.concurrent.for(failures)(
  'a recipient that $name reports failure without replaying its work',
  { timeout: 15_000 },
  async ({ turn }, { bed, expect }) => {
    const { sender, recipient } = await createBotPair(bed);
    bed.pi.configure({
      sessions: {
        [sender.session.id]: {
          turns: [
            { requests: [botMessage(recipient)], text: 'Research delegated.' },
            {
              requests: [{ path: '/api/internal/threads' }],
              text: 'The recipient failure was reported.',
            },
          ],
        },
        [recipient.session.id]: { turns: [turn] },
      },
    });

    await submitPrompt(bed, sender.session.id);

    await expect
      .poll(async () => (await snapshot(bed, sender.session.id)).view.messages.at(-1), {
        timeout: 5000,
      })
      .toMatchObject({
        role: 'assistant',
        content: [{ type: 'text', text: 'The recipient failure was reported.' }],
      });
    const results = httpResults(bed, sender.session.id);
    const receipt = (results[0].body as { messages: Array<MessageReceipt> }).messages[0];
    const report = results[1].body as { threads: Array<ThreadListing> };
    const failed = report.threads.find((thread) => thread.id === recipient.session.id)!.messages[0];
    expect(failed).toMatchObject({
      messageId: receipt.messageId,
      outcome: 'failed',
      result: expect.any(String),
    });
    expect(promptsFor(bed, recipient.session.id)).toHaveLength(1);

    await bed.restart();
    bed.pi.configure({
      sessions: {
        [sender.session.id]: {
          turns: [
            {
              requests: [{ path: `/api/internal/bot-messages?id=${receipt.messageId}` }],
              text: 'Failure history verified.',
            },
          ],
        },
      },
    });
    await submitPrompt(bed, sender.session.id, 'Check the failed research.');

    await expect.poll(() => httpResults(bed, sender.session.id)).toHaveLength(3);
    expect(httpResults(bed, sender.session.id)[2].body).toEqual({ messages: [failed] });
    expect(promptsFor(bed, recipient.session.id)).toHaveLength(1);
    expect(promptsFor(bed, sender.session.id)).toHaveLength(3);
  },
);
