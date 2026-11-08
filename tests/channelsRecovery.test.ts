import { afterEach, beforeEach, expect, it } from 'vitest';

import { channelEvent, channelsFixture, deferred } from './channelsFixture.ts';
import type { DeliveryPart } from '../src/channel/delivery/records.ts';

import type { ProviderResult } from '../src/channel/providerTypes.ts';

let fixture: ReturnType<typeof channelsFixture>;

beforeEach(() => {
  fixture = channelsFixture();
});

afterEach(async () => {
  await fixture.close();
});

it('gates guild admission on the exact thread receipt and reconciles uncertainty without parent fallback', async () => {
  const connection = await fixture.online('discord');

  fixture.ensureConversation.mockResolvedValueOnce({ state: 'uncertain', error: 'lost_receipt' });

  const event = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('start', {
      channel_key: '20',
      guild_key: '10',
      thread_key: '30',
      external_message_key: '30',
      conversation_start: true,
    }),
  );

  await fixture.channels.flush();

  expect(fixture.repository.getEvent(event.id)?.state).toBe('pending');
  expect(fixture.submitTurn).not.toHaveBeenCalled();
  expect(fixture.send).not.toHaveBeenCalled();

  await fixture.channels.recover();
  await fixture.channels.flush();

  expect(fixture.ensureConversation).toHaveBeenCalledTimes(2);
  expect(fixture.ensureConversation.mock.calls[1][0]).toMatchObject({
    delivery: { destination: { channel_key: '20', guild_key: '10', thread_key: '' } },
    part: { payload: { external_message_key: '30' } },
  });
  expect(fixture.repository.getEvent(event.id)?.state).toBe('running');
  expect(fixture.submitTurn).toHaveBeenCalledTimes(1);
});

it('does not admit a conversation against a mismatched thread receipt', async () => {
  const connection = await fixture.online('discord');

  fixture.ensureConversation.mockResolvedValueOnce({ state: 'sent', messageKey: 'wrongThread' });

  const event = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('start', {
      channel_key: '20',
      guild_key: '10',
      thread_key: '30',
      external_message_key: '30',
      conversation_start: true,
    }),
  );

  await fixture.channels.flush();

  expect(fixture.repository.listDeliveries()[0].state).toBe('uncertain');
  expect(fixture.repository.getEvent(event.id)?.state).toBe('pending');
  expect(fixture.submitTurn).not.toHaveBeenCalled();
  expect(fixture.send).not.toHaveBeenCalled();
});

it('never replays interrupted multipart sends and keeps the embedded legacy attempt shape', async () => {
  const connection = await fixture.online();
  const event = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent(),
  );

  fixture.repository.updateEvent(event.id, { state: 'rejected' });

  const delivery = await fixture.channels.sendMessage(
    'caller',
    'multi',
    { connection_id: connection.id, channel_key: '-9' },
    '😀'.repeat(2001),
  );

  expect(delivery.parts.map((part) => [...part.text].length)).toEqual([2000, 1]);

  const first = delivery.parts[0];
  const stamp = new Date().toISOString();

  fixture.repository.updateDelivery(delivery.id, {
    parts: [
      {
        ...first,
        state: 'sending',
        attempts: 1,
        history: [{ state: 'sending', error: null, inserted_at: stamp, updated_at: stamp }],
      },
      delivery.parts[1],
    ],
  });
  await fixture.channels.recover();
  await fixture.channels.tick();

  const recovered = fixture.repository.getDelivery(delivery.id)!;

  expect(recovered.state).toBe('uncertain');
  expect(recovered.parts[0].history[0].state).toBe('uncertain');
  expect(fixture.send).not.toHaveBeenCalled();

  const row = fixture.database.sqlite
    .prepare<[number], { parts: string }>('SELECT parts FROM channel_deliveries WHERE id = ?')
    .get(delivery.id)!;

  expect(Object.keys((JSON.parse(row.parts) as Array<DeliveryPart>)[0]).sort()).toEqual([
    'attempts',
    'history',
    'inserted_at',
    'message_key',
    'payload',
    'position',
    'state',
    'text',
    'updated_at',
  ]);
});

it('fences a provider request on disconnect and does not use a replacement token', async () => {
  const connection = await fixture.online();
  const event = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent(),
  );

  fixture.repository.updateEvent(event.id, { state: 'rejected' });

  const started = deferred<void>();
  const request = deferred<ProviderResult>();

  fixture.send.mockImplementationOnce(async () => {
    started.resolve();

    return request.promise;
  });

  const delivery = await fixture.channels.sendMessage(
    'caller',
    'held',
    { connection_id: connection.id, channel_key: '-9' },
    'Held',
  );
  const scan = fixture.channels.tick();

  await started.promise;
  await fixture.channels.disconnect(connection.id);
  await scan;

  expect(fixture.repository.getDelivery(delivery.id)?.state).toBe('uncertain');

  fixture.secrets.set(connection.secret_ref, 'replacement');
  request.resolve({ state: 'sent', messageKey: 'late' });
  await fixture.channels.connect(connection.id);
  await fixture.channels.tick();

  expect(fixture.send).toHaveBeenCalledTimes(1);
  expect(fixture.send.mock.calls[0][0].token).toBe('privateCredential');
  expect(fixture.repository.getDelivery(delivery.id)?.state).toBe('uncertain');
});

it('makes admission ambiguity durable and prevents later messages overtaking that source', async () => {
  const connection = await fixture.online();
  const first = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('first'),
  );

  fixture.repository.updateEvent(first.id, { state: 'admitting', admission_session_id: 'orphan' });

  const second = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('second'),
  );

  await fixture.channels.recover();
  await fixture.channels.flush();

  expect(fixture.repository.getEvent(first.id)?.state).toBe('uncertain');
  expect(fixture.repository.getEvent(second.id)?.state).toBe('pending');
  expect(fixture.submitTurn).not.toHaveBeenCalled();
});

it('fails media closed rather than submitting attachment-only messages without preparation', async () => {
  const connection = await fixture.online();
  const event = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('media', {
      text: '',
      metadata: { attachments: [{ file_id: 'opaque', kind: 'document' }] },
    }),
  );

  await fixture.channels.flush();

  expect(fixture.repository.getEvent(event.id)?.state).toBe('failed');
  expect(fixture.submitTurn).not.toHaveBeenCalled();
  expect(fixture.repository.listDeliveries()[0].purpose).toBe('information');
});
