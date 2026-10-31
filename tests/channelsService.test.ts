import { afterEach, beforeEach, expect, it } from 'vitest';

import { channelEvent, channelsFixture } from './channelsFixture.js';

let fixture: ReturnType<typeof channelsFixture>;

beforeEach(() => {
  fixture = channelsFixture();
});

afterEach(async () => {
  await fixture.close();
});

it('atomically deduplicates ingress and cursor, with per-sender Telegram routes', async () => {
  const connection = await fixture.online();
  const first = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('one', { cursor: '11' }),
  );
  const duplicate = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('one', { cursor: '12' }),
  );
  const second = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('two', { actor_key: '8' }),
  );

  expect(duplicate.id).toBe(first.id);
  expect(fixture.channels.status(connection.id)?.cursor).toBe('11');
  expect(second.binding_id).not.toBe(first.binding_id);
  await expect(
    fixture.channels.receiveEvent(
      connection.id,
      connection.epoch,
      channelEvent('denied', { actor_key: '9' }),
    ),
  ).rejects.toThrow('forbidden_or_stale');
  expect(fixture.repository.listEvents()).toHaveLength(2);
});

it('shares guild threads but isolates Discord DMs and rejects bot echoes', async () => {
  const connection = await fixture.online('discord');
  const thread = { guild_key: '10', channel_key: '20', thread_key: '30' };
  const a = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('a', thread),
  );
  const b = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('b', { ...thread, actor_key: '8' }),
  );
  const c = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('c', { channel_key: '40' }),
  );
  const d = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('d', { channel_key: '40', actor_key: '8' }),
  );

  expect(a.binding_id).toBe(b.binding_id);
  expect(c.binding_id).not.toBe(d.binding_id);

  fixture.repository.updateConnection(connection.id, { allowed_sender_ids: ['123'] });

  await expect(
    fixture.channels.receiveEvent(
      connection.id,
      connection.epoch,
      channelEvent('echo', { actor_key: '123' }),
    ),
  ).rejects.toThrow('forbidden_or_stale');
});

it('only advertises verified exact destinations and scopes idempotent receipts to their caller', async () => {
  const connection = await fixture.online();

  await fixture.channels.receiveEvent(connection.id, connection.epoch, channelEvent());

  const destinations = await fixture.channels.messageDestinations();

  expect(destinations).toEqual([
    {
      connection_id: connection.id,
      provider: 'telegram',
      label: 'Test',
      channel_key: '-9',
      guild_key: '',
      thread_key: '',
    },
  ]);

  const destination = { connection_id: connection.id, channel_key: '-9' };
  const first = await fixture.channels.sendMessage('caller', 'key', destination, 'Explicit text');

  expect(
    (await fixture.channels.sendMessage('caller', 'key', destination, 'Explicit text')).id,
  ).toBe(first.id);
  await expect(
    fixture.channels.sendMessage('caller', 'key', destination, 'Changed'),
  ).rejects.toThrow('idempotency_conflict');
  await expect(
    fixture.channels.sendMessage('caller', 'other', { ...destination, thread_key: 'spoof' }, 'No'),
  ).rejects.toThrow('forbidden_or_stale');
  expect(() => fixture.channels.messageStatus('otherCaller', first.id)).toThrow('not_found');
  expect(fixture.channels.messageStatus('caller', first.id).id).toBe(first.id);

  await fixture.channels.tick();

  expect(fixture.send).toHaveBeenCalledTimes(1);
  expect(fixture.channels.deliveryStatus(first.id)?.state).toBe('sent');
});

it('durably replies once to completed direct channel turns alongside lifecycle reactions', async () => {
  const connection = await fixture.online();
  const event = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent(),
  );

  await fixture.channels.flush();

  const running = fixture.repository.getEvent(event.id)!;

  expect(running.state).toBe('running');

  fixture.turns.set(running.turn_id!, {
    id: running.turn_id!,
    status: 'completed',
    started_at: new Date().toISOString(),
    result: {
      content: [
        { type: 'thinking', text: 'private reasoning' },
        { type: 'text', text: 'Channel answer' },
      ],
    },
  });
  await fixture.channels.flush();

  expect(fixture.repository.getEvent(event.id)?.state).toBe('completed');

  const replies = fixture.repository
    .listDeliveries()
    .filter((delivery) => delivery.purpose === 'reply');

  expect(replies).toHaveLength(1);
  expect(replies[0]).toMatchObject({
    source_key: `turn:${running.turn_id}`,
    state: 'sent',
    parts: [{ text: 'Channel answer' }],
  });
  expect(JSON.stringify(fixture.repository.listDeliveries())).not.toContain('private reasoning');

  await fixture.channels.flush();

  expect(
    fixture.repository.listDeliveries().filter((delivery) => delivery.purpose === 'reply'),
  ).toHaveLength(1);
  expect(fixture.submitTurn).toHaveBeenCalledTimes(1);
});

it('fences bound action tools by live generation and retires old route authority on reset', async () => {
  const connection = await fixture.online();
  const event = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent(),
  );

  await fixture.channels.flush();

  const binding = fixture.repository.getBinding(event.binding_id!)!;
  const context = {
    session_id: binding.session_id!,
    agent_id: connection.agent_id,
    generation: 'generation',
  };

  expect(await fixture.channels.performAction(context, { action: 'status' })).toMatchObject({
    binding_id: binding.id,
    actions: ['status', 'send'],
  });
  await expect(
    fixture.channels.performAction(
      { ...context, generation: 'stale' },
      { action: 'send', text: 'No' },
    ),
  ).rejects.toThrow('forbidden_or_stale');
  await expect(fixture.channels.performAction(context, { action: 'pin' })).rejects.toThrow(
    'unsupported_action',
  );

  const replacement = fixture.channels.resetBinding(binding.id, binding.epoch);

  expect(replacement.session_id).toBe(binding.session_id);
  expect(fixture.repository.getBinding(binding.id)?.session_id).toBe(binding.session_id);
  await expect(
    fixture.channels.performAction(context, { action: 'send', text: 'Old authority' }),
  ).rejects.toThrow('forbidden_or_stale');
});

it('recovers interrupted admissions by source without a second session turn', async () => {
  const connection = await fixture.online();
  const event = await fixture.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent(),
  );

  fixture.repository.updateBinding(event.binding_id!, { session_id: 'existing' });
  fixture.repository.updateEvent(event.id, {
    state: 'admitting',
    admission_session_id: 'existing',
  });
  fixture.sources.set(`channel:${event.id}`, { id: 'reserved', status: 'queued' });
  await fixture.channels.recover();

  expect(fixture.repository.getEvent(event.id)).toMatchObject({
    turn_id: 'reserved',
    state: 'running',
  });
  expect(fixture.submitTurn).not.toHaveBeenCalled();
});

it('durably reserves Telegram ACKs and never repeats an uncertain callback', async () => {
  const connection = await fixture.online();
  const input = channelEvent('callback', { kind: 'interaction', text: '/status' });
  const event = await fixture.channels.receiveEvent(connection.id, connection.epoch, input);
  const sink = fixture.start.mock.calls[0][2];

  fixture.answerInteraction.mockResolvedValue('uncertain');

  await expect(sink.answerInteraction!('privateCallbackToken', input, 'Accepted')).rejects.toThrow(
    'interaction_uncertain',
  );
  await expect(
    sink.answerInteraction!('privateCallbackToken', input, 'Accepted'),
  ).rejects.toThrow();
  expect(fixture.answerInteraction).toHaveBeenCalledTimes(1);
  expect(fixture.repository.getEvent(event.id)?.interaction_ack_state).toBe('uncertain');
  expect(JSON.stringify(fixture.repository.listEvents())).not.toContain('privateCallbackToken');
});
