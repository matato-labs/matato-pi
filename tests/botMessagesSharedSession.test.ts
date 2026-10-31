import { expect, it } from 'vitest';

import { fixture } from './botMessagesFixture.js';

it('does not attribute interleaved web or automation events to queued bot work', async () => {
  const c = fixture();
  const sent = await c.send('queued bot work', { reply: 'none' });

  await c.service.tick();

  const message = c.repo.get(sent.messageId)!;
  const destination = message.sessionId!;

  c.sessions.contexts.set(destination, {
    agentId: 2,
    generation: 'webTurn',
    status: 'working',
  });
  c.advance(20000);
  await c.service.onSessionEvent(destination, 'webTurn', {
    type: 'agent_start',
  });
  await c.service.onSessionEvent(destination, 'webTurn', {
    type: 'message_end',
    message: { role: 'assistant', content: 'Unrelated web output' },
  });
  await c.service.onSessionEvent(destination, 'webTurn', { type: 'activity' });
  await c.service.onSessionEvent(destination, 'webTurn', {
    type: 'agent_settled',
  });

  expect(c.repo.get(message.id)).toMatchObject({
    status: 'running',
    started: false,
    result: null,
    updatedAt: message.updatedAt,
  });

  const key = `bot-message:${message.id}`;

  c.sessions.startTurn(key);

  const peer = c.sessions.peerContext(destination)!;

  await c.service.onSessionEvent(destination, peer.generation, {
    type: 'message_end',
    message: { role: 'assistant', content: 'Unpersisted output' },
  });

  expect(c.repo.get(message.id)!.result).toBeNull();

  const result = {
    role: 'assistant',
    content: 'Owned durable result',
    stopReason: 'stop',
  };

  c.sessions.finish(key, result);
  c.sessions.contexts.set(destination, {
    agentId: 2,
    generation: 'automationTurn',
    status: 'working',
  });
  await c.service.onSessionEvent(destination, 'automationTurn', {
    type: 'message_end',
    message: { role: 'assistant', content: 'Unrelated automation output' },
  });

  expect(c.repo.get(message.id)).toMatchObject({
    status: 'completed',
    result: JSON.stringify(result),
  });
});

it('does not make unrelated shared-session work a child of a bot message still queued in the turn ledger', async () => {
  const c = fixture();
  const sent = await c.send('queued bot work', { reply: 'none' });

  await c.service.tick();

  const destination = c.repo.get(sent.messageId)!.sessionId!;

  c.sessions.submitTurn(destination, { message: 'Web request' }, { key: 'webTurn', kind: 'web' });
  c.sessions.startTurn('webTurn');

  const own = (
    await c.service.sendMessage(destination, {
      bot_ids: ['1'],
      message: 'Web request',
      reply: 'none',
    })
  ).messages[0]!;

  expect(own.parentId).not.toBe(sent.messageId);
  expect(c.repo.get(own.parentId!)!).toMatchObject({
    parentId: null,
    recipientId: 2,
    generation: c.sessions.turnBySource('webTurn')!.id,
  });

  c.sessions.finish('webTurn');
  c.sessions.startTurn(`bot-message:${sent.messageId}`);

  await expect(
    c.service.sendMessage(destination, {
      bot_ids: ['1'],
      message: 'Ancestor request',
    }),
  ).rejects.toThrow('ancestor');
});
