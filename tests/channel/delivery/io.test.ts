import Database from 'better-sqlite3';
import { join } from 'node:path';

import {
  connectIntegration,
  outgoingMessages,
  receiveMessage,
  test,
} from '../../support/channels/fixtures.ts';

import type { ChannelTestBed } from '../../support/channels/fixtures.ts';
import type { ProviderRequest } from '../../support/channels/providerTypes.ts';

const providers: Array<ProviderRequest['provider']> = ['telegram', 'discord'];

interface StoredPart {
  state: string;
  attempts: number;
  history: Array<{ state: string }>;
}

function replyDeliveries(bed: ChannelTestBed, connectionId: number) {
  const database = new Database(
    join(bed.environment.HOME!, '.config', 'matato-pi-dev', 'matato-pi.sqlite3'),
    { readonly: true, fileMustExist: true },
  );

  try {
    return database
      .prepare<[number], { state: string; parts: string }>(
        `SELECT state, parts FROM channel_deliveries
         WHERE connection_id = ? AND purpose = 'reply' ORDER BY id`,
      )
      .all(connectionId)
      .map((row) => ({ state: row.state, parts: JSON.parse(row.parts) as Array<StoredPart> }));
  } finally {
    database.close();
  }
}

function messageText(request: ProviderRequest): string {
  const text = request.body[request.provider === 'telegram' ? 'text' : 'content'];

  if (typeof text !== 'string') throw new Error('Missing outbound text');

  return text;
}

test.concurrent.for(providers)(
  '%s splits a long Unicode reply in order on the original route',
  { timeout: 20_000 },
  async (provider, { channelBed: bed, expect }) => {
    const text = Array.from({ length: 600 }, (_, index) => `${index}😀界e\u0301`).join('|');
    const witness = 'The next reply follows every Unicode part.';
    bed.pi.configure({ turns: [{ text }, { text: witness }] });
    await connectIntegration(bed, provider);
    const path = provider === 'telegram' ? '/sendMessage' : '/channels/42/messages';
    const held = bed.provider.holdNext(provider, path);

    await receiveMessage(bed, provider);
    expect(await held.received).toMatchObject({ provider, path });
    expect(outgoingMessages(bed, provider)).toHaveLength(1);
    held.release();

    await expect
      .poll(() => outgoingMessages(bed, provider).map(messageText).join(''), { timeout: 15_000 })
      .toBe(text);
    await receiveMessage(bed, provider, { id: 2 });
    await expect
      .poll(() => outgoingMessages(bed, provider).at(-1)?.body, { timeout: 5000 })
      .toMatchObject(provider === 'telegram' ? { text: witness } : { content: witness });

    const messages = outgoingMessages(bed, provider);
    const parts = messages.slice(0, -1).map(messageText);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join('')).toBe(text);
    expect(messages.map(messageText).join('')).toBe(text + witness);
    for (const message of messages) {
      const part = messageText(message);
      expect(part.length).toBeGreaterThan(0);
      expect(provider === 'telegram' ? part.length : [...part].length).toBeLessThanOrEqual(
        provider === 'telegram' ? 4096 : 2000,
      );
      expect(Buffer.from(part, 'utf8').toString('utf8')).toBe(part);
      expect(message.path).toBe(provider === 'telegram' ? '/sendMessage' : '/channels/42/messages');
      if (provider === 'telegram') expect(message.body.chat_id).toBe('42');
      else expect(message.body.allowed_mentions).toEqual({ parse: [] });
    }
    expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(2);
  },
);

test.concurrent.for(providers)(
  '%s aborts actual sends on disconnect and shutdown without replaying uncertain parts',
  { timeout: 30_000 },
  async (provider, { channelBed: bed, expect }) => {
    const stale = 'Do not replay this reply.😀'.repeat(180);
    bed.pi.configure({ turns: [{ text: stale }] });
    const connection = await connectIntegration(bed, provider);
    const connectionPath = `/api/ui/connections/${connection.id}`;
    const sendPath = provider === 'telegram' ? '/sendMessage' : '/channels/42/messages';
    const held = bed.provider.holdNext(provider, sendPath);

    await receiveMessage(bed, provider);
    expect(await held.received).toMatchObject({ provider, path: sendPath, method: 'POST' });
    expect(outgoingMessages(bed, provider)).toHaveLength(1);
    expect((await bed.request(`${connectionPath}/disconnect`, { method: 'POST' })).status).toBe(
      204,
    );
    await held.aborted;
    held.release();
    await expect
      .poll(() => replyDeliveries(bed, connection.id)[0]?.parts[0], { timeout: 5000 })
      .toMatchObject({ state: 'uncertain', attempts: 1, history: [{ state: 'uncertain' }] });

    await bed.restart();
    bed.pi.configure({ turns: [{ text: 'The reconnected route works.' }, { text: stale }] });
    expect((await bed.request(`${connectionPath}/connect`, { method: 'POST' })).status).toBe(204);
    await receiveMessage(bed, provider, { id: 2, channelId: '43' });
    await expect.poll(() => outgoingMessages(bed, provider), { timeout: 5000 }).toHaveLength(2);
    expect(outgoingMessages(bed, provider)[1]).toMatchObject({
      path: provider === 'telegram' ? '/sendMessage' : '/channels/43/messages',
      body:
        provider === 'telegram'
          ? { chat_id: '43', text: 'The reconnected route works.' }
          : { content: 'The reconnected route works.' },
    });

    const shutdownPath = provider === 'telegram' ? '/sendMessage' : '/channels/44/messages';
    const interrupted = bed.provider.holdNext(provider, shutdownPath);
    await receiveMessage(bed, provider, { id: 3, channelId: '44' });
    expect(await interrupted.received).toMatchObject({ provider, path: shutdownPath });
    await bed.restart();
    await interrupted.aborted;
    interrupted.release();
    expect(replyDeliveries(bed, connection.id)[2]).toMatchObject({ state: 'uncertain' });

    bed.pi.configure({ turns: [{ text: 'An independent route still works.' }] });
    await receiveMessage(bed, provider, { id: 4, channelId: '45' });
    await expect.poll(() => outgoingMessages(bed, provider), { timeout: 5000 }).toHaveLength(4);
    const messages = outgoingMessages(bed, provider);
    expect(messages.map(messageText)).toEqual([
      messageText(await held.received),
      'The reconnected route works.',
      messageText(await interrupted.received),
      'An independent route still works.',
    ]);
    expect(messages[3]).toMatchObject({
      path: provider === 'telegram' ? '/sendMessage' : '/channels/45/messages',
      body: provider === 'telegram' ? { chat_id: '45' } : { allowed_mentions: { parse: [] } },
    });
    const deliveries = replyDeliveries(bed, connection.id);
    for (const delivery of [deliveries[0], deliveries[2]]) {
      expect(delivery.state).toBe('uncertain');
      expect(delivery.parts.length).toBeGreaterThan(1);
      expect(delivery.parts[0]).toMatchObject({
        state: 'uncertain',
        attempts: 1,
        history: [{ state: 'uncertain' }],
      });
      expect(delivery.parts.slice(1).every((part) => part.attempts === 0)).toBe(true);
    }
    expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(4);
  },
);
