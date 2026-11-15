import { test } from '../../support/fixtures.ts';
import {
  botMessage,
  createBotPair,
  holdForConfirmation,
  httpResults,
  promptsFor,
  snapshot,
  submitPrompt,
} from '../../support/bots/fixtures.ts';
import { retainedData } from '../../support/bots/retainedData.ts';
import type { MessageReceipt, ThreadListing } from '../../support/bots/fixtures.ts';

test.concurrent.for(['sender', 'recipient'] as const)(
  'deleting a delegation %s cancels and hides its message tree without replay after restart',
  { timeout: 15_000 },
  async (role, { bed, expect }) => {
    const pair = await createBotPair(bed);
    const { sender, recipient } = pair;
    bed.pi.configure({
      sessions: {
        [sender.session.id]: {
          turns: [{ requests: [botMessage(recipient)], text: 'Waiting for delegated work.' }],
        },
        [recipient.session.id]: {
          turns: [holdForConfirmation('A stale result that must not be delivered.')],
        },
      },
    });
    await submitPrompt(bed, sender.session.id);
    await expect
      .poll(async () => (await snapshot(bed, recipient.session.id)).view.dialog, { timeout: 5000 })
      .toMatchObject({ id: 'hold' });
    const receipt = (
      httpResults(bed, sender.session.id)[0].body as { messages: Array<MessageReceipt> }
    ).messages[0];
    const deleted = pair[role];
    const survivor = role === 'sender' ? recipient : sender;

    const response = await bed.request(`/api/ui/agents/${deleted.agent.id}`, { method: 'DELETE' });

    expect(response.status).toBe(204);
    expect((await bed.request(`/api/ui/sessions/${deleted.session.id}/snapshot`)).status).toBe(404);
    const retained = retainedData(bed, deleted.agent.id);
    expect(retained.agent).toMatchObject({ deleted_at: expect.any(String) });
    expect(retained.messages.length).toBeGreaterThan(0);
    expect(retained.messages).toEqual(
      retained.messages.map((message) => ({
        ...message,
        status: 'failed',
        delivery_status: 'disabled',
      })),
    );
    if (role === 'sender')
      expect(retainedData(bed, recipient.agent.id).turns).toContainEqual(
        expect.objectContaining({ source_kind: 'bot_message', status: 'cancelled' }),
      );
    const previousResults = httpResults(bed, survivor.session.id).length;
    bed.pi.configure({
      sessions: {
        [survivor.session.id]: {
          turns: [
            {
              requests: [
                { path: `/api/internal/bot-messages?id=${receipt.messageId}` },
                { path: '/api/internal/threads' },
              ],
              text: 'The surviving bot still works.',
            },
          ],
        },
      },
    });

    await bed.restart();
    await submitPrompt(
      bed,
      survivor.session.id,
      'Check cancellation without restarting the deleted bot.',
    );

    await expect
      .poll(() => httpResults(bed, survivor.session.id))
      .toHaveLength(previousResults + 2);
    const [result, threads] = httpResults(bed, survivor.session.id).slice(-2);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ messages: [] });
    expect(threads.status).toBe(200);
    expect(
      (threads.body as { threads: Array<ThreadListing> }).threads.map((thread) => thread.id),
    ).toEqual([survivor.session.id]);
    expect(promptsFor(bed, deleted.session.id)).toHaveLength(1);
    expect(promptsFor(bed, survivor.session.id)).toHaveLength(2);
    expect(retainedData(bed, deleted.agent.id)).toEqual(retained);
    expect(
      (await bed.request(`/api/ui/sessions/${deleted.session.id}/open`, { method: 'POST' })).status,
    ).toBe(404);
  },
);
