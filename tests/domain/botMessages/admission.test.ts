import { vi } from 'vitest';

import { createBotMessages } from '../../../src/domain/botMessages/index.ts';
import { domainTest } from '../../support/bots/domainFixture.ts';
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

function gate() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

domainTest.concurrent.for(['recipient lookup', 'active source lookup'] as const)(
  'fences a generation change during %s before reserving or admitting work',
  async (stage, { bots, expect }) => {
    const entered = gate();
    const released = gate();
    const pause = async () => {
      entered.resolve();
      await released.promise;
    };
    const roster = await bots.dependencies.agents.list();
    const turn = await bots.sessions.activeTurn(bots.sender.session.id);
    const lookup =
      stage === 'recipient lookup'
        ? vi.spyOn(bots.dependencies.agents, 'list').mockImplementationOnce(async () => {
            await pause();
            return roster;
          })
        : vi.spyOn(bots.sessions, 'activeTurn').mockImplementationOnce(async () => {
            await pause();
            return turn;
          });
    const onMessageQueued = vi.fn();
    const service = createBotMessages({ ...bots.dependencies, onMessageQueued });
    const params = { bot_ids: [String(bots.recipient.agent.id)], message: 'Stale research.' };
    const pending = service.sendMessage(bots.sender.session.id, params);
    const rejection = expect(pending).rejects.toThrow('generation changed');

    await entered.promise;
    bots.peer.generation = 'generation2';
    released.resolve();

    await rejection;
    expect(bots.repositories.botMessages.list()).toEqual([]);
    expect(onMessageQueued).not.toHaveBeenCalled();
    lookup.mockRestore();

    const admitted = (await service.sendMessage(bots.sender.session.id, params)).messages[0];
    expect(bots.repositories.botMessages.get(admitted.parentId!)).toMatchObject({
      generation: 'generation2',
    });
    expect(onMessageQueued).toHaveBeenCalledTimes(1);
    expect(bots.repositories.botMessages.list()).toHaveLength(2);
  },
);

domainTest.concurrent(
  'deduplicates within one source generation but creates a new tree for the next',
  async ({ bots, expect }) => {
    const first = (await bots.send()).messages[0];
    expect((await bots.send()).messages[0].messageId).toBe(first.messageId);

    bots.peer.generation = 'generation2';
    const second = (await bots.send()).messages[0];

    expect(second.messageId).not.toBe(first.messageId);
    expect(second.parentId).not.toBe(first.parentId);
    expect(
      bots.repositories.botMessages
        .list({ parentId: null })
        .map((root) => root.generation)
        .sort(),
    ).toEqual(['generation1', 'generation2']);
    expect(bots.repositories.botMessages.list({ childrenOnly: true })).toHaveLength(2);
  },
);

domainTest.concurrent(
  'rolls back the root and all siblings when a continuation reservation fails',
  async ({ bots, expect }) => {
    const repository = bots.repositories.botMessages;
    const source = await bots.sessions.activeTurn(bots.sender.session.id);
    const onMessageQueued = vi.fn<NonNullable<typeof bots.dependencies.onMessageQueued>>(
      (message, turn) => {
        expect(bots.database.sqlite.inTransaction).toBe(true);
        expect(repository.get(message.id)).toEqual(message);
        expect(turn).toEqual(source);
        if (message.recipientId === bots.specialist.agent.id) throw new Error('Reservation failed');
      },
    );
    const service = createBotMessages({ ...bots.dependencies, onMessageQueued });
    const params = {
      bot_ids: [String(bots.recipient.agent.id), String(bots.specialist.agent.id)],
      message: 'Research both topics.',
    };

    await expect(service.sendMessage(bots.sender.session.id, params)).rejects.toThrow(
      'Reservation failed',
    );

    expect(onMessageQueued).toHaveBeenCalledTimes(2);
    expect(repository.list()).toEqual([]);
    expect(bots.repositories.sessions.turns()).toHaveLength(1);
    expect(bots.sessions.submitTurn).not.toHaveBeenCalled();
    onMessageQueued.mockImplementation(() => {});

    const admitted = await service.sendMessage(bots.sender.session.id, params);
    const duplicate = await service.sendMessage(bots.sender.session.id, params);

    expect(duplicate).toEqual(admitted);
    expect(repository.list({ parentId: null })).toHaveLength(1);
    expect(
      repository
        .list({ childrenOnly: true })
        .map((message) => message.id)
        .sort(),
    ).toEqual(admitted.messages.map((message) => message.messageId).sort());
    expect(onMessageQueued).toHaveBeenCalledTimes(4);
  },
);
