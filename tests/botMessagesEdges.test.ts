import { expect, it } from 'vitest';
import { createBotMessages } from '../src/domain/botMessages/index.js';
import { fixture } from './botMessagesFixture.js';

it("honors the session port's archived/pinned own-thread selection before opened peers", async () => {
  const c = fixture();
  const archived = c.sessions.createForAgent(1);
  const pinned = c.sessions.createForAgent(1);
  const sent = await c.send();
  await c.service.tick();
  const service = createBotMessages({
    ...c.dependencies,
    sessions: {
      get: (id) => c.sessions.get(id),
      list: () => c.sessions.list(),
      listForAgent: () => [c.sessions.get(pinned)!, c.sessions.get('source')!],
      createForAgent: (id) => c.sessions.createForAgent(id),
      open: (id) => c.sessions.open(id),
      peerContext: (id) => c.sessions.peerContext(id),
      submitTurn: (id, input, source) => c.sessions.submitTurn(id, input, source),
      turnBySource: (key) => c.sessions.turnBySource(key),
      retryRejectedTurn: (id) => c.sessions.retryRejectedTurn(id),
      stop: (id) => c.sessions.stop(id),
    },
  });
  const ids = (await service.listThreads('source')).threads.map((thread) => thread.id);
  expect(ids).toEqual([pinned, 'source', c.repo.get(sent.messageId)!.sessionId]);
  expect(ids).not.toContain(archived);
});

it('waits for unrelated busy recipient sessions before dispatch and fences ownership changes', async () => {
  const c = fixture();
  const other = c.sessions.createForAgent(2);
  c.sessions.contexts.get(other)!.status = 'working';
  const sent = await c.send();
  await c.service.tick();
  expect(c.repo.get(sent.messageId)!.status).toBe('queued');
  expect(c.sessions.submitted).toHaveLength(0);
  c.sessions.contexts.get(other)!.status = 'settled';
  c.sessions.sessions.get('source')!.agentId = 3;
  await c.service.tick();
  expect(c.repo.get(sent.messageId)!.status).toBe('failed');
  expect(c.repo.get(sent.messageId)!.deliveryStatus).toBe('disabled');
  expect(c.sessions.submitted).toHaveLength(0);
});

it('does not wait for one-way children and rejects archived participants at completion', async () => {
  const c = fixture();
  const parent = await c.send('parent', { reply: 'none' });
  await c.service.tick();
  c.sessions.startTurn(`bot-message:${parent.messageId}`);
  const source = c.repo.get(parent.messageId)!.sessionId!;
  const child = (await c.service.sendMessage(source, { bot_ids: ['3'], message: 'one way', reply: 'none' }))
    .messages[0]!;
  await c.complete(parent.messageId);
  expect(c.repo.get(parent.messageId)!.status).toBe('completed');
  expect(c.repo.get(child.messageId)!.status).toBe('running');
  c.profiles.get(3)!.archivedAt = 'now';
  await c.complete(child.messageId);
  expect(c.repo.get(child.messageId)).toMatchObject({
    status: 'failed',
    result: 'Source or recipient missing or archived at completion',
  });
});

it('preserves legacy receipt stopReason mapping and grapheme-safe result truncation', async () => {
  const c = fixture();
  const sent = await c.send('limited', { reply: 'none' });
  await c.service.tick();
  await c.complete(
    sent.messageId,
    { role: 'assistant', content: 'e\u0301'.repeat(25000), stopReason: 'length' },
    'failed',
  );
  const row = c.repo.get(sent.messageId)!;
  expect(row.status).toBe('completed');
  const segments = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(row.result!)];
  expect(segments).toHaveLength(24000);
  expect(row.result!.endsWith('e\u0301')).toBe(true);
});

it('rejects durable source keys with image input and never submits to a replaced destination owner', async () => {
  const c = fixture();
  const sent = await c.send();
  await c.service.tick();
  await c.complete(sent.messageId);
  const result = c.sessions.turnBySource(`bot-result:${sent.messageId}`)!;
  result.input.images = [];
  c.repo.update(sent.messageId, { deliveryStatus: 'pending' });
  await c.service.tick();
  expect(c.repo.get(sent.messageId)!.deliveryStatus).toBe('disabled');
  const destination = c.repo.get(sent.messageId)!.sessionId!;
  c.sessions.sessions.get(destination)!.agentId = 3;
  const next = await c.send('new owner', { rework: true, reply: 'none' });
  await c.service.tick();
  expect(c.repo.get(next.messageId)!.sessionId).not.toBe(destination);
  expect(c.sessions.get(c.repo.get(next.messageId)!.sessionId!)!.agentId).toBe(2);
});

it('claims result delivery once even when workers race', async () => {
  const c = fixture();
  const root = c.row();
  const sent = c.row({
    parentId: root.id,
    recipientId: 2,
    status: 'completed',
    deliveryStatus: 'pending',
    result: 'answer',
  });
  await Promise.all([c.service.tick(), createBotMessages(c.dependencies).tick()]);
  expect(c.repo.get(sent.id)!.deliveryStatus).toBe('consumed');
  expect(c.sessions.submitted.map((call) => call.key)).toEqual([`bot-result:${sent.id}`]);
});
