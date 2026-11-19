import type { BotListing, MessageReceipt, ThreadListing } from '../../support/bots/fixtures.ts';
import { test } from '../../support/fixtures.ts';
import { retainedData } from '../../support/bots/retainedData.ts';
import {
  botMessage,
  confirmTurn,
  createBotPair,
  holdForConfirmation,
  httpResults,
  promptsFor,
  snapshot,
  submitPrompt,
} from '../../support/bots/fixtures.ts';

test.concurrent('messages wait for a busy recipient and execute in order without unsolicited replies', async ({
  bed,
  expect,
}) => {
  const { sender, recipient } = await createBotPair(bed);
  bed.pi.configure({
    sessions: {
      [sender.session.id]: {
        turns: [
          {
            requests: [
              { path: '/api/internal/agents' },
              botMessage(recipient, { message: 'First research task.', reply: 'none' }),
              botMessage(recipient, { message: 'Second research task.', reply: 'none' }),
            ],
            text: 'Tasks queued.',
          },
          { requests: [{ path: '/api/internal/threads' }], text: 'Queue checked.' },
        ],
      },
      [recipient.session.id]: {
        turns: [
          holdForConfirmation(),
          { text: 'First task finished.' },
          { text: 'Second task finished.' },
        ],
      },
    },
  });
  await submitPrompt(bed, recipient.session.id, 'Hold the existing task.');
  await expect
    .poll(async () => (await snapshot(bed, recipient.session.id)).view.dialog)
    .toMatchObject({ id: 'hold' });

  await submitPrompt(bed, sender.session.id);

  await expect.poll(() => httpResults(bed, sender.session.id)).toHaveLength(3);
  const receipts = httpResults(bed, sender.session.id);
  expect((receipts[0].body as { bots: Array<BotListing> }).bots).toContainEqual(
    expect.objectContaining({ id: String(recipient.agent.id), status: 'busy' }),
  );
  const first = (receipts[1].body as { messages: Array<MessageReceipt> }).messages[0];
  const second = (receipts[2].body as { messages: Array<MessageReceipt> }).messages[0];
  expect([first.outcome, second.outcome]).toEqual(['queued', 'queued']);
  expect(first.messageId).not.toBe(second.messageId);
  expect(promptsFor(bed, recipient.session.id)).toHaveLength(1);

  await confirmTurn(bed, recipient.session.id);

  await expect
    .poll(async () => (await snapshot(bed, recipient.session.id)).view.messages.at(-1), {
      timeout: 6000,
    })
    .toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'Second task finished.' }],
    });
  await submitPrompt(bed, sender.session.id, 'Check both queued tasks.');
  await expect.poll(() => httpResults(bed, sender.session.id)).toHaveLength(4);
  const { threads } = httpResults(bed, sender.session.id)[3].body as {
    threads: Array<ThreadListing>;
  };
  const completed = threads.find((thread) => thread.id === recipient.session.id)!.messages;
  expect(completed).toMatchObject([
    {
      messageId: first.messageId,
      outcome: 'completed',
      result: expect.stringContaining('First task finished.'),
    },
    {
      messageId: second.messageId,
      outcome: 'completed',
      result: expect.stringContaining('Second task finished.'),
    },
  ]);
  expect(
    promptsFor(bed, recipient.session.id)
      .slice(1)
      .map((command) => command.message),
  ).toEqual([
    expect.stringContaining('First research task.'),
    expect.stringContaining('Second research task.'),
  ]);
  expect(promptsFor(bed, sender.session.id)).toHaveLength(2);
}, 15_000);

test.concurrent('restart keeps queued work behind uncertain admission until an explicit stop cancels it', async ({
  bed,
  expect,
}) => {
  const { sender, recipient } = await createBotPair(bed);
  bed.pi.configure({
    sessions: {
      [sender.session.id]: {
        turns: [{ requests: [botMessage(recipient, { reply: 'none' })], text: 'Research queued.' }],
      },
      [recipient.session.id]: { turns: [holdForConfirmation()] },
    },
  });
  await submitPrompt(bed, recipient.session.id, 'This old task must not replay.');
  await expect
    .poll(async () => (await snapshot(bed, recipient.session.id)).view.dialog)
    .toMatchObject({ id: 'hold' });
  await submitPrompt(bed, sender.session.id);
  await expect.poll(() => httpResults(bed, sender.session.id)).toHaveLength(1);
  const receipt = (
    httpResults(bed, sender.session.id)[0].body as { messages: Array<MessageReceipt> }
  ).messages[0];
  expect(receipt.outcome).toBe('queued');
  bed.pi.configure({
    sessions: {
      [sender.session.id]: {
        turns: [
          {
            requests: [{ path: `/api/internal/bot-messages?id=${receipt.messageId}` }],
            text: 'Cancellation verified.',
          },
        ],
      },
      [recipient.session.id]: { turns: [{ text: 'Queued work must not bypass uncertainty.' }] },
    },
  });

  await bed.restart();

  await expect
    .poll(() => retainedData(bed, recipient.agent.id).turns, { timeout: 5000 })
    .toEqual([
      expect.objectContaining({ source_kind: 'web', status: 'uncertain' }),
      expect.objectContaining({ source_kind: 'bot_message', status: 'queued' }),
    ]);
  expect((await snapshot(bed, recipient.session.id)).view.messages).toHaveLength(1);
  expect(promptsFor(bed, recipient.session.id)).toHaveLength(1);

  const stopped = await bed.request(`/api/ui/sessions/${recipient.session.id}/stop`, {
    method: 'POST',
  });

  expect(stopped.status).toBe(204);
  await expect
    .poll(
      () =>
        retainedData(bed, recipient.agent.id).messages.find(
          (message) => message.id === receipt.messageId,
        )?.status,
      { timeout: 5000 },
    )
    .toBe('failed');
  expect(retainedData(bed, recipient.agent.id).turns.map((turn) => turn.status)).toEqual([
    'cancelled',
    'cancelled',
  ]);
  await submitPrompt(bed, sender.session.id, 'Check the explicitly cancelled work.');
  await expect.poll(() => httpResults(bed, sender.session.id)).toHaveLength(2);
  expect(httpResults(bed, sender.session.id)[1].body).toMatchObject({
    messages: [
      {
        messageId: receipt.messageId,
        outcome: 'failed',
        threadId: recipient.session.id,
        result: expect.stringContaining('Session stopped'),
      },
    ],
  });
  expect(promptsFor(bed, recipient.session.id)).toHaveLength(1);
  expect(promptsFor(bed, sender.session.id)).toHaveLength(2);
}, 15_000);
