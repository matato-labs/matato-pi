import { expect, it, vi } from 'vitest';

import { BotTurnRejectedError, createBotMessages } from '../src/domain/botMessages/index.js';
import { fixture } from './botMessagesFixture.js';

it('recovers pending results once and marks unacknowledged sends uncertain without replay', async () => {
  const c = fixture();
  const root = c.row();
  const pending = c.row({
    parentId: root.id,
    recipientId: 2,
    sessionId: null,
    status: 'completed',
    result: 'Recovered answer',
    deliveryStatus: 'pending',
  });
  const sending = c.row({
    parentId: root.id,
    recipientId: 3,
    sessionId: null,
    status: 'completed',
    result: 'Possibly sent',
    deliveryStatus: 'sending',
  });
  const worker = createBotMessages(c.dependencies);

  await worker.recover();

  expect(c.repo.get(sending.id)!.deliveryStatus).toBe('uncertain');
  expect(c.repo.get(pending.id)!.deliveryStatus).toBe('pending');

  await worker.tick();
  await worker.recover();
  await worker.tick();

  expect(c.repo.get(pending.id)!.deliveryStatus).toBe('consumed');
  expect(c.sessions.submitted.map((call) => call.key)).toEqual([`bot-result:${pending.id}`]);
});

it('recovers a persisted result turn after a lost acknowledgement without resubmitting it', async () => {
  const c = fixture();
  const sent = await c.send();

  await c.service.tick();
  await c.complete(sent.messageId);
  c.repo.update(sent.messageId, { deliveryStatus: 'sending' });

  const worker = createBotMessages(c.dependencies);

  await worker.recover();
  await worker.tick();

  expect(c.repo.get(sent.messageId)!.deliveryStatus).toBe('consumed');
  expect(c.sessions.submitted.map((call) => call.key)).toEqual([
    `bot-message:${sent.messageId}`,
    `bot-result:${sent.messageId}`,
  ]);
});

it('retries definite pre-admission result rejection, never an ambiguous transport failure', async () => {
  const c = fixture();
  const sent = await c.send();

  await c.service.tick();
  c.sessions.submissionFailure = new BotTurnRejectedError('Admission queue full');
  await c.complete(sent.messageId);

  expect(c.repo.get(sent.messageId)!.deliveryStatus).toBe('pending');

  c.sessions.submissionFailure = new Error('socket closed after writing');
  await c.service.tick();

  expect(c.repo.get(sent.messageId)!.deliveryStatus).toBe('uncertain');

  c.sessions.submissionFailure = null;
  await createBotMessages(c.dependencies).recover();
  await c.service.tick();

  expect(c.sessions.submitted).toHaveLength(1);
});

it('retries only an explicitly rejected durable result turn, without counting a second wake', async () => {
  const c = fixture();
  const sent = await c.send();

  await c.service.tick();
  await c.complete(sent.messageId);

  const result = c.sessions.turnBySource(`bot-result:${sent.messageId}`)!;

  result.status = 'failed';
  result.response = { success: false };
  await c.service.tick();

  expect(c.sessions.retries).toEqual([result.id]);
  expect(result.status).toBe('queued');
  expect(c.repo.get(sent.messageId)!.deliveryStatus).toBe('consumed');

  result.status = 'uncertain';
  result.response = null;
  await c.service.tick();

  expect(c.repo.get(sent.messageId)!.deliveryStatus).toBe('uncertain');
  expect(c.sessions.retries).toHaveLength(1);
  expect(c.sessions.submitted).toHaveLength(2);
});

it('refuses mismatched durable source-key input rather than executing or delivering it', async () => {
  const c = fixture();
  const sent = await c.send();

  await c.service.tick();
  await c.complete(sent.messageId);

  const result = c.sessions.turnBySource(`bot-result:${sent.messageId}`)!;

  result.input = { message: 'different payload' };
  c.repo.update(sent.messageId, { deliveryStatus: 'pending' });
  await c.service.tick();

  expect(c.repo.get(sent.messageId)!.deliveryStatus).toBe('disabled');
  expect(c.sessions.submitted).toHaveLength(2);
});

it('preserves live execution and captured output across worker-only restart', async () => {
  const c = fixture();
  const sent = await c.send('held', { reply: 'none' });

  await c.service.tick();

  const key = `bot-message:${sent.messageId}`;

  c.sessions.startTurn(key);

  const turn = c.sessions.turnBySource(key)!;

  turn.result = { role: 'assistant', content: 'Captured before restart', stopReason: 'stop' };
  await c.service.tick();

  expect(c.repo.get(sent.messageId)!.result).toContain('Captured before restart');

  const worker = createBotMessages(c.dependencies);

  await worker.recover();

  expect(c.repo.get(sent.messageId)!.status).toBe('running');

  c.sessions.finish(key, turn.result);
  await worker.tick();

  expect(c.repo.get(sent.messageId)!.status).toBe('completed');
  expect(c.repo.get(sent.messageId)!.result).toContain('Captured before restart');
  expect(c.sessions.submitted).toHaveLength(1);
});

it('fails interrupted work without a durable turn and completed-child continuation without replay', async () => {
  const c = fixture();
  const root = c.row();
  const interrupted = c.row({ parentId: root.id, sessionId: null, recipientId: 2 });
  const continuation = c.row({ parentId: root.id, sessionId: null, recipientId: 3 });
  const child = c.row({
    parentId: continuation.id,
    sessionId: null,
    status: 'completed',
    deliveryStatus: 'consumed',
  });

  await c.service.recover();

  expect(c.repo.get(interrupted.id)).toMatchObject({
    status: 'failed',
    result: 'Recipient interrupted; automatic replay is disabled',
  });
  expect(c.repo.get(continuation.id)!.result).toContain('refusing to resend completed children');
  expect(c.repo.get(child.id)!.status).toBe('completed');
  expect(c.sessions.submitted).toEqual([]);
});

it('recovers terminal cancelled and uncertain execution as explicit failures', async () => {
  const c = fixture();
  const sent = await c.send('held', { reply: 'none' });

  await c.service.tick();

  const turn = c.sessions.turnBySource(`bot-message:${sent.messageId}`)!;

  turn.status = 'uncertain';
  turn.error = 'Runtime lost after admission; automatic replay disabled';
  await createBotMessages(c.dependencies).recover();

  expect(c.repo.get(sent.messageId)).toMatchObject({ status: 'failed', result: turn.error });
  expect(c.sessions.submitted).toHaveLength(1);
});

it.each(['working', 'settled', 'interrupted'])(
  'fails work without a durable turn regardless of peer status %s',
  async (status) => {
    const c = fixture();
    const destination = c.sessions.createForAgent(2);

    c.sessions.contexts.get(destination)!.status = status;

    const root = c.row();
    const message = c.row({
      parentId: root.id,
      recipientId: 2,
      sessionId: destination,
      result: 'prior output',
      started: true,
    });

    await c.service.recover();

    expect(c.repo.get(message.id)!.result).toBe(
      'Recipient interrupted; automatic replay is disabled',
    );
    expect(c.repo.get(message.id)!.status).toBe('failed');
    expect(c.sessions.submitted).toEqual([]);
  },
);

it('observes current events and rejects stale generations while completing from the durable turn', async () => {
  const c = fixture();
  const sent = await c.send('held', { reply: 'none' });

  await c.service.tick();

  const key = `bot-message:${sent.messageId}`;

  c.sessions.startTurn(key);
  await c.service.tick();

  const message = c.repo.get(sent.messageId)!;
  const destination = message.sessionId!;
  const peer = c.sessions.contexts.get(destination)!;

  await c.service.onSessionEvent(destination, 'oldRuntime', {
    type: 'message_end',
    message: { role: 'assistant', content: 'stale' },
  });

  expect(c.repo.get(message.id)!.result).toBeNull();

  await c.service.onSessionEvent(destination, peer.generation, {
    type: 'message_end',
    message: { role: 'assistant', content: 'current', stopReason: 'stop' },
  });

  const result = { role: 'assistant' as const, content: 'durable', stopReason: 'stop' };

  c.sessions.finish(key, result);
  await c.service.onSessionEvent(destination, peer.generation, { type: 'agent_settled' });

  expect(c.repo.get(message.id)).toMatchObject({
    status: 'completed',
    result: JSON.stringify(result),
  });
});

it('does not complete work from events without a durable turn', async () => {
  const c = fixture();
  const destination = c.sessions.createForAgent(2);
  const peer = c.sessions.contexts.get(destination)!;
  const root = c.row();
  const message = c.row({ parentId: root.id, recipientId: 2, sessionId: destination });

  await c.service.onSessionEvent(destination, peer.generation, { type: 'agent_start' });
  await c.service.onSessionEvent(destination, peer.generation, {
    type: 'message_end',
    message: { role: 'assistant', content: 'not a durable completion', stopReason: 'stop' },
  });
  await c.service.onSessionEvent(destination, peer.generation, { type: 'agent_settled' });

  expect(c.repo.get(message.id)!.status).toBe('running');

  await c.service.tick();

  expect(c.repo.get(message.id)).toMatchObject({
    status: 'failed',
    result: 'Recipient interrupted; automatic replay is disabled',
  });
  expect(c.sessions.submitted).toEqual([]);
});

it('preserves outstanding children when a crash leaves their parent without a durable turn', async () => {
  const c = fixture();
  const root = c.row();
  const parent = c.row({ parentId: root.id, sessionId: null, recipientId: 2 });
  const child = c.row({
    parentId: parent.id,
    status: 'queued',
    sessionId: null,
    deliveryStatus: 'pending',
  });

  await c.service.recover();

  expect(c.repo.get(parent.id)!.status).toBe('waiting');
  expect(c.repo.get(child.id)!.status).toBe('queued');
  expect(c.sessions.submitted).toEqual([]);
});

it('stores ISO timestamps and captures newer durable turn progress', async () => {
  const c = fixture();
  const sent = await c.send('held', { reply: 'none' });

  expect(c.repo.get(sent.messageId)!.insertedAt).toBe('2026-01-01T00:00:00.000Z');

  await c.service.tick();

  const key = `bot-message:${sent.messageId}`;

  c.sessions.startTurn(key);

  const turn = c.sessions.turnBySource(key)!;

  c.advance(1000);
  turn.updatedAt = c.dependencies.now().toISOString();
  await c.service.tick();

  expect(c.repo.get(sent.messageId)!.updatedAt).toBe('2026-01-01T00:00:01.000Z');
});

it('refreshes activity only for the current generation and fails genuinely stalled trees', async () => {
  const c = fixture();
  const sent = await c.send('held', { reply: 'none' });

  await c.service.tick();

  const key = `bot-message:${sent.messageId}`;

  c.sessions.startTurn(key);
  await c.service.tick();

  const message = c.repo.get(sent.messageId)!;

  c.advance(230000);
  await c.service.onSessionEvent(message.sessionId!, 'stale', { type: 'activity' });

  expect(c.repo.get(message.id)!.updatedAt).toBe(message.updatedAt);

  await c.service.onSessionEvent(
    message.sessionId!,
    c.sessions.peerContext(message.sessionId!)!.generation,
    {
      type: 'activity',
    },
  );
  c.advance(20000);
  await c.service.tick();

  expect(c.repo.get(message.id)!.status).toBe('running');

  c.advance(241000);
  await c.service.tick();

  expect(c.repo.get(message.id)).toMatchObject({
    status: 'failed',
    result: 'Tree stalled without progress for four minutes',
  });
  expect(c.sessions.submitted).toHaveLength(1);
});

it('expires old queued work before dispatch and counts consumed and uncertain wakes tree-wide', async () => {
  const c = fixture();
  const sent = await c.send('expired', { reply: 'none' });

  c.advance(86400001);
  await c.service.tick();

  expect(c.repo.get(sent.messageId)).toMatchObject({
    status: 'failed',
    result: 'Queue TTL expired',
  });

  const root = c.row();
  const branch = c.row({ parentId: root.id, status: 'waiting', sessionId: null });

  for (let i = 0; i < 48; i++)
    c.row({
      parentId: branch.id,
      status: 'completed',
      deliveryStatus: i % 2 === 0 ? 'consumed' : 'uncertain',
    });

  const overLimit = c.row({
    parentId: root.id,
    recipientId: 2,
    sessionId: null,
    status: 'completed',
    result: 'answer',
    deliveryStatus: 'pending',
  });

  await c.service.tick();

  expect(c.repo.get(overLimit.id)!.deliveryStatus).toBe('disabled');
  expect(c.sessions.submitted).toEqual([]);
});

it('fails handled execution and handled result continuation explicitly', async () => {
  const c = fixture();
  const sent = await c.send('handled', { reply: 'none' });

  c.sessions.handleNext = true;
  await c.service.tick();

  expect(c.repo.get(sent.messageId)!.result).toContain('handled without executing');

  const parent = await c.send('parent', { reply: 'none' });

  await c.service.tick();
  c.sessions.startTurn(`bot-message:${parent.messageId}`);

  const source = c.repo.get(parent.messageId)!.sessionId!;
  const child = (await c.service.sendMessage(source, { bot_ids: ['3'], message: 'child' }))
    .messages[0]!;

  c.sessions.finish(`bot-message:${parent.messageId}`);
  await c.service.tick();
  c.sessions.handleNext = true;
  await c.complete(child.messageId);

  expect(c.repo.get(child.messageId)!.deliveryStatus).toBe('disabled');
  expect(c.repo.get(parent.messageId)).toMatchObject({
    status: 'failed',
    result: 'Result prompt was handled without executing a turn',
  });
});

it('bounds result text, reports provider failures, and drains its worker on stop', async () => {
  vi.useFakeTimers();

  const c = fixture();

  try {
    const sent = await c.send('long', { reply: 'none' });

    await c.service.start();
    await c.service.start();
    c.sessions.finish(
      `bot-message:${sent.messageId}`,
      { role: 'assistant', content: '🙂'.repeat(25000), stopReason: 'error' },
      'failed',
    );
    await vi.advanceTimersByTimeAsync(1000);

    expect(c.repo.get(sent.messageId)!.status).toBe('failed');
    expect([...c.repo.get(sent.messageId)!.result!]).toHaveLength(24000);

    await c.service.stop();

    expect(vi.getTimerCount()).toBe(0);
    expect(c.sessions.submitted).toHaveLength(1);
  } finally {
    await c.service.stop();
    vi.useRealTimers();
  }
});
