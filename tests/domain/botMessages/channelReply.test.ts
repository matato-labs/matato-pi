import type { Provider } from '../../../src/shared/apiTypes.ts';
import { createConversation } from '../../support/fixtures.ts';
import {
  botMessage,
  confirmTurn,
  holdForConfirmation,
  promptsFor,
  snapshot,
} from '../../support/bots/fixtures.ts';
import {
  connectIntegration,
  conversationFor,
  outgoingMessages,
  receiveMessage,
  telegramUpdate,
  test,
} from '../../support/channels/fixtures.ts';

const providers: Array<Provider> = ['telegram', 'discord'];

test.concurrent.for(providers)(
  '%s delegated results return to the original route after another conversation uses the bot',
  { timeout: 20_000 },
  async (provider, { channelBed: bed, expect }) => {
    const connection = await connectIntegration(bed, provider);
    const source = await conversationFor(bed, connection);
    const recipient = await createConversation(bed, { name: 'Museum researcher' });
    bed.pi.configure({
      sessions: {
        [source.id]: {
          turns: [
            { requests: [botMessage(recipient)], text: 'Working on the original request.' },
            { text: 'The other request is acknowledged.' },
            { text: 'Delegated answer for the original request.' },
          ],
        },
        [recipient.session.id]: { turns: [holdForConfirmation('Museum opening hours checked.')] },
      },
    });
    await receiveMessage(bed, provider);
    await expect
      .poll(async () => (await snapshot(bed, recipient.session.id)).view.dialog, { timeout: 5000 })
      .toMatchObject({ id: 'hold' });
    await expect.poll(() => outgoingMessages(bed, provider), { timeout: 5000 }).toHaveLength(1);

    if (provider === 'telegram')
      bed.provider.telegram.push(
        telegramUpdate(2, {
          chat: { id: -100, type: 'supergroup' },
          text: 'Another conversation needs help.',
        }),
      );
    else await receiveMessage(bed, provider, { id: 2, channelId: '43' });
    await expect.poll(() => outgoingMessages(bed, provider), { timeout: 5000 }).toHaveLength(2);
    await confirmTurn(bed, recipient.session.id);

    await expect.poll(() => outgoingMessages(bed, provider), { timeout: 7000 }).toHaveLength(3);
    const replies = outgoingMessages(bed, provider).map((request) => ({
      route: request.body.chat_id ?? request.path,
      text: request.body.text ?? request.body.content,
    }));
    const original = provider === 'telegram' ? '42' : '/channels/42/messages';
    const other = provider === 'telegram' ? '-100' : '/channels/43/messages';
    expect(replies).toEqual([
      { route: original, text: 'Working on the original request.' },
      { route: other, text: 'The other request is acknowledged.' },
      { route: original, text: 'Delegated answer for the original request.' },
    ]);
    expect(promptsFor(bed, source.id)).toHaveLength(3);
    expect(promptsFor(bed, source.id)[2].message).toContain('"origin":"bot_result"');
    expect(promptsFor(bed, recipient.session.id)).toHaveLength(1);
  },
);
