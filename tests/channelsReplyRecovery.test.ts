import { afterEach, beforeEach, expect, it } from 'vitest';

import { buildDelivery } from '../src/channel/outbox.js';
import { channelEvent, channelsFixture } from './channelsFixture.js';

let fixture: ReturnType<typeof channelsFixture>;

beforeEach(() => {
  fixture = channelsFixture();
});

afterEach(async () => {
  await fixture.close();
});

it('resumes an adopted multipart reply at its unsent part without replaying its receipt', async () => {
  const connection = await fixture.online();
  const event = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent(),
  );

  fixture.repository.updateEvent(event.id, { state: 'completed' });

  const binding = fixture.repository.getBinding(event.binding_id!)!;
  const seed = buildDelivery({ key: 'turn:legacy', purpose: 'reply' }, connection, binding, [
    'send',
    { text: 'x'.repeat(2001) },
  ]);
  const stamp = new Date().toISOString();

  seed.current_part = 1;
  seed.parts[0] = {
    ...seed.parts[0],
    state: 'sent',
    attempts: 1,
    message_key: 'oldReceipt',
    history: [{ state: 'sent', error: null, inserted_at: stamp, updated_at: stamp }],
  };

  const delivery = fixture.repository.insertDelivery(seed);

  await fixture.channels.recover();
  await fixture.channels.tick();

  expect(fixture.send).toHaveBeenCalledTimes(1);
  expect(fixture.send.mock.calls[0][0].part.position).toBe(1);
  expect(fixture.repository.getDelivery(delivery.id)).toMatchObject({
    state: 'sent',
    current_part: 2,
    parts: [
      { message_key: 'oldReceipt', attempts: 1 },
      { message_key: '42', attempts: 1 },
    ],
  });
});

it('never replays an adopted reply whose provider attempt was interrupted', async () => {
  const connection = await fixture.online();
  const event = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent(),
  );

  fixture.repository.updateEvent(event.id, { state: 'completed' });

  const binding = fixture.repository.getBinding(event.binding_id!)!;
  const seed = buildDelivery({ key: 'turn:interrupted', purpose: 'reply' }, connection, binding, [
    'send',
    { text: 'Uncertain reply' },
  ]);
  const stamp = new Date().toISOString();

  seed.parts[0] = {
    ...seed.parts[0],
    state: 'sending',
    attempts: 1,
    history: [{ state: 'sending', error: null, inserted_at: stamp, updated_at: stamp }],
  };

  const delivery = fixture.repository.insertDelivery(seed);

  await fixture.channels.recover();
  await fixture.channels.tick();

  expect(fixture.repository.getDelivery(delivery.id)).toMatchObject({
    state: 'uncertain',
    parts: [{ state: 'uncertain', attempts: 1 }],
  });
  expect(fixture.send).not.toHaveBeenCalled();
});

it('reconciles a persisted turn reply after event-completion interruption without a duplicate send', async () => {
  const connection = await fixture.online();
  const event = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent(),
  );

  await fixture.channels.flush();

  const running = fixture.repository.getEvent(event.id)!;

  fixture.turns.set(running.turn_id!, {
    id: running.turn_id!,
    status: 'completed',
    result: { role: 'assistant', content: [{ type: 'text', text: 'Answer' }] },
  });
  await fixture.channels.flush();
  fixture.repository.updateEvent(event.id, { state: 'running' });
  await fixture.channels.recover();
  await fixture.channels.flush();

  expect(
    fixture.repository.listDeliveries().filter((delivery) => delivery.purpose === 'reply'),
  ).toHaveLength(1);
  expect(fixture.send).toHaveBeenCalledTimes(1);
  expect(fixture.repository.getEvent(event.id)?.state).toBe('completed');
});
