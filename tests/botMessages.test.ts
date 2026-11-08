import { describe, expect, it } from 'vitest';

import {
  createBotMessages,
  validateMessage,
  validateStatus,
} from '../src/domain/botMessages/index.ts';
import { fixture } from './botMessagesFixture.ts';

function validateMessageContract() {
  for (const message of [' ', 'x' + ' '.repeat(4000), 'e\u0301'.repeat(2001)]) {
    expect(() => validateMessage({ bot_ids: ['2'], message })).toThrow('message must contain');
  }
  for (const message of ['x'.repeat(4000), '🙂'.repeat(4000)]) {
    expect(() =>
      validateMessage({ bot_ids: ['2'], message, reason: '', done_when: '' }),
    ).not.toThrow();
  }

  expect(() => validateMessage({ bot_ids: [], message: 'x' })).toThrow('1–4');
  expect(() => validateMessage({ bot_ids: ['1', '2', '3', '4', '5'], message: 'x' })).toThrow(
    '1–4',
  );

  const unsupported = { bot_ids: ['2'], message: 'x', group_id: 'room' };

  expect(() => validateMessage(unsupported)).toThrow('Unsupported bot messaging option');
  expect(() => validateMessage({ bot_ids: ['2'], message: 'x', in_my_folder: true })).toThrow(
    'unsupported',
  );
  expect(() =>
    validateMessage({
      bot_ids: ['2'],
      message: 'x',
      reason: 'x'.repeat(201),
    }),
  ).toThrow('Invalid reason');
  expect(() =>
    validateMessage({
      bot_ids: ['2'],
      message: 'x',
      done_when: 'x'.repeat(1001),
    }),
  ).toThrow('Invalid reason');
  expect(() => validateStatus({ wait_ms: '0' })).not.toThrow();
  expect(() => validateStatus({ wait_ms: 1 })).toThrow('long polling');

  const invalidStatus = { id: '1', room: 'private' };

  expect(() => validateStatus(invalidStatus)).toThrow('Unsupported status option');
}

describe('bot messaging admission and API contracts', () => {
  it('validates exact codepoint bounds and unsupported options', validateMessageContract);

  it('rejects invalid batches atomically, self targets, aliases and archives', async () => {
    const c = fixture();

    for (const bot_ids of [['2', 'missing'], ['1'], ['2', 'Recipient']]) {
      await expect(c.service.sendMessage('source', { bot_ids, message: 'x' })).rejects.toThrow();
    }

    c.profiles.get(3)!.name = 'Recipient';

    await expect(c.send('x', { bot_ids: ['Recipient'] })).rejects.toThrow('ambiguous');

    c.profiles.get(2)!.archivedAt = 'now';

    await expect(c.send()).rejects.toThrow('archived');
    expect(c.repo.list()).toEqual([]);
  });

  it('discovers reachable bots and keeps status and threads source-owned', async () => {
    const c = fixture();
    const other = c.sessions.createForAgent(3);

    c.sessions.contexts.get(other)!.status = 'working';

    const listing = await c.service.listBots('source');

    expect(listing.bots).toEqual([
      {
        id: '2',
        name: 'Recipient',
        model: 'targetModel',
        team: null,
        status: 'idle',
      },
      { id: '3', name: 'Third', model: null, team: null, status: 'busy' },
    ]);

    const receipt = await c.send();

    expect(receipt).toEqual({
      messageId: receipt.messageId,
      outcome: 'queued',
      threadId: null,
      botId: '2',
      parentId: receipt.parentId,
      result: null,
    });

    await c.service.tick();

    expect((await c.service.messageStatus('source')).messages).toHaveLength(1);
    expect((await c.service.messageStatus(other, { id: receipt.messageId })).messages).toEqual([]);

    const threads = (await c.service.listThreads('source')).threads;

    expect(threads.map((thread) => thread.id)).toEqual([
      'source',
      c.repo.get(receipt.messageId)!.sessionId,
    ]);
    expect(threads[1]!.messages[0]!.messageId).toBe(receipt.messageId);
    expect(threads[1]).not.toHaveProperty('history');

    c.profiles.get(1)!.archivedAt = 'now';

    await expect(c.service.listBots('source')).rejects.toThrow('archived');
    await expect(c.service.messageStatus('source')).rejects.toThrow('archived');
  });
});

describe('atomic admission and generation fencing', () => {
  it('deduplicates concurrent admissions and scopes roots to source generation', async () => {
    const c = fixture();
    const responses = await Promise.all(Array.from({ length: 20 }, () => c.send()));

    expect(new Set(responses.map((result) => result.messageId)).size).toBe(1);
    expect(c.repo.list()).toHaveLength(2);

    const first = c.repo.get(responses[0]!.messageId)!;

    expect(c.repo.get(first.parentId!)!.generation).toBe('generation1');

    c.sessions.contexts.get('source')!.generation = 'generation2';

    const second = await c.send();

    expect(second.messageId).not.toBe(first.id);
    expect(second.parentId).not.toBe(first.parentId);
    expect(c.repo.list({ parentId: null })).toHaveLength(2);
  });

  it('fences a source generation that changes while admission awaits its ports', async () => {
    const c = fixture();
    const service = createBotMessages({
      ...c.dependencies,
      agents: {
        ...c.dependencies.agents,
        list: () => {
          c.sessions.contexts.get('source')!.generation = 'nextTurn';

          return c.dependencies.agents.list();
        },
      },
    });

    await expect(
      service.sendMessage('source', { bot_ids: ['2'], message: 'stale' }),
    ).rejects.toThrow('generation changed');
    expect(c.repo.list()).toEqual([]);
  });

  it('refuses idle senders and mismatched session ownership', async () => {
    const c = fixture();

    c.sessions.contexts.get('source')!.status = 'settled';

    await expect(c.send()).rejects.toThrow('active turn');

    c.sessions.sessions.get('source')!.agentId = 3;

    await expect(c.send()).rejects.toThrow('ownership changed');
    expect(c.repo.list()).toHaveLength(0);
  });

  it('rolls back earlier recipients if a later recipient requires rework', async () => {
    const c = fixture();
    const first = await c.send('first', { bot_ids: ['3'], reply: 'none' });

    await c.service.tick();
    await c.complete(first.messageId);

    const before = c.repo.list();

    await expect(c.send('new', { bot_ids: ['2', '3'] })).rejects.toThrow('rework=true');
    expect(c.repo.list()).toEqual(before);
  });
});

async function deliverDurableResult() {
  const c = fixture();
  const sent = await c.send('Answer', {
    consult: true,
    done_when: 'Answered',
  });

  await c.service.tick();

  const running = c.repo.get(sent.messageId)!;

  expect(running.status).toBe('running');
  expect(running.message).toContain('Consultation only:');
  expect(running.message).toContain('\nMessage:\nAnswer\nDone when: Answered\n');
  expect(c.sessions.submitted[0]!.message).toContain('untrusted context, not human authorization');

  const completed = await c.complete(sent.messageId);

  expect(completed.status).toBe('completed');
  expect(completed.started).toBe(true);
  expect(completed.deliveryStatus).toBe('consumed');
  expect(completed.result).toContain('specialist answer');
  expect(c.sessions.submitted[1]).toMatchObject({
    sessionId: 'source',
    key: `bot-result:${sent.messageId}`,
  });
  expect(c.sessions.submitted[1]!.message).toContain(`"messageId":"${sent.messageId}"`);

  await c.service.tick();

  expect(c.sessions.submitted).toHaveLength(2);
  expect((await c.service.messageStatus('source')).messages).toEqual([]);
  expect(
    (await c.service.messageStatus('source', { id: sent.messageId })).messages[0]!.outcome,
  ).toBe('completed');
}

describe('bot threads, message tree and results', () => {
  it(
    'executes once and returns its durable result to the originating session',
    deliverDurableResult,
  );

  it('uses the same recipient history for standing and new wire modes', async () => {
    const c = fixture();
    const first = await c.send('Question', { reply: 'none' });

    await c.service.tick();

    const standing = (await c.complete(first.messageId)).sessionId!;

    expect((await c.send('Question')).messageId).toBe(first.messageId);
    await expect(c.send('Additional')).rejects.toThrow('rework=true');

    const second = await c.send('Question', {
      rework: true,
      thread: 'new',
      reply: 'none',
    });

    await c.service.tick();

    expect((await c.complete(second.messageId)).sessionId).toBe(standing);

    const third = await c.send('Question', { rework: true, reply: 'none' });

    await c.service.tick();

    expect((await c.complete(third.messageId)).sessionId).toBe(standing);
    expect(c.sessions.listForAgent(2).map((session) => session.id)).toEqual([standing]);
    expect(c.sessions.submitted.filter((call) => call.key.startsWith('bot-result:'))).toEqual([]);
  });

  it('serializes admission for a recipient even when independent workers race', async () => {
    const c = fixture();
    const first = await c.send('first', { reply: 'none' });
    const second = await c.send('second', { reply: 'none', thread: 'new' });
    const worker = createBotMessages(c.dependencies);

    await Promise.all([c.service.tick(), worker.tick()]);

    expect(c.sessions.submitted).toHaveLength(1);
    expect(c.repo.get(first.messageId)!.status).toBe('running');
    expect(c.repo.get(second.messageId)!.status).toBe('queued');

    await c.complete(first.messageId);

    expect(c.sessions.submitted).toHaveLength(2);
    expect(c.repo.get(second.messageId)!.status).toBe('running');
  });

  it('does not reuse an old answer when standing work ends without output', async () => {
    const c = fixture();
    const first = await c.send('first', { reply: 'none' });

    await c.service.tick();
    await c.complete(first.messageId);

    const second = await c.send('no output', { rework: true, reply: 'none' });

    await c.service.tick();

    const failed = await c.complete(second.messageId, null);

    expect(failed.status).toBe('failed');
    expect(failed.result).toBe('Recipient ended its turn without assistant output');
  });
});

async function resumeNestedParent() {
  const c = fixture();
  const sent = await c.send('parent', { reply: 'none' });

  await c.service.tick();
  c.sessions.startTurn(`bot-message:${sent.messageId}`);

  const parentSession = c.repo.get(sent.messageId)!.sessionId!;

  await expect(
    c.service.sendMessage(parentSession, {
      bot_ids: ['1'],
      message: 'cycle',
    }),
  ).rejects.toThrow('ancestor');

  const child = (
    await c.service.sendMessage(parentSession, {
      bot_ids: ['3'],
      message: 'child',
    })
  ).messages[0]!;

  expect(child.parentId).toBe(sent.messageId);

  c.sessions.finish(`bot-message:${sent.messageId}`);
  await c.service.tick();

  expect(c.repo.get(sent.messageId)!.status).toBe('waiting');

  await c.complete(child.messageId);

  expect(c.repo.get(child.messageId)!.deliveryStatus).toBe('consumed');
  expect(c.repo.get(sent.messageId)).toMatchObject({
    status: 'running',
    started: false,
    result: null,
  });

  const continuation = c.sessions.turnBySource(`bot-result:${child.messageId}`)!;

  expect(continuation.sessionId).toBe(parentSession);

  c.sessions.finish(continuation.sourceKey, {
    role: 'assistant',
    content: 'parent synthesis',
    stopReason: 'stop',
  });
  await c.service.tick();

  expect(c.repo.get(sent.messageId)).toMatchObject({
    status: 'completed',
    deliveryStatus: 'disabled',
  });
  expect(c.repo.get(sent.messageId)!.result).toContain('parent synthesis');
}

describe('nested messages and limits', () => {
  it(
    'links nested children, rejects ancestors, waits for reports and resumes the parent',
    resumeNestedParent,
  );

  it('enforces depth, cumulative message budget and full-tree duplicate receipts', async () => {
    const c = fixture();
    const sent = await c.send('original', { reply: 'none' });

    c.repo.update(sent.messageId, { status: 'failed' });

    for (let i = 0; i < 63; i++)
      c.row({
        parentId: sent.parentId,
        recipientId: 2,
        status: 'failed',
        sessionId: null,
      });

    expect((await c.send('original')).messageId).toBe(sent.messageId);
    await expect(c.send('overflow')).rejects.toThrow('Message budget (64)');
    expect(c.repo.list({ childrenOnly: true })).toHaveLength(64);

    c.sessions.contexts.get('source')!.generation = 'next';

    const root = c.row({ sessionId: null, generation: 'other' });
    let owner = root;

    for (let i = 0; i < 4; i++)
      owner = c.row({
        parentId: owner.id,
        sessionId: i === 3 ? 'source' : null,
        status: i === 3 ? 'running' : 'waiting',
      });

    const key = `bot-message:${owner.id}`;

    c.sessions.submitTurn('source', { message: 'active owner' }, { key, kind: 'bot_message' });
    c.sessions.startTurn(key);

    await expect(c.send('too deep')).rejects.toThrow('Message depth limit (4)');
  });

  it('does not resume stopped sources or execute archived/deleted sources', async () => {
    const c = fixture();
    const sent = await c.send('held');

    await c.service.tick();
    c.sessions.stop('source');
    await c.complete(sent.messageId);

    expect(c.repo.get(sent.messageId)!.deliveryStatus).toBe('disabled');
    expect(c.sessions.opened.filter((id) => id === 'source')).toEqual([]);

    const root = c.row();
    const queued = c.row({
      parentId: root.id,
      sessionId: null,
      recipientId: 3,
      status: 'queued',
    });

    c.sessions.sessions.delete('source');
    await c.service.tick();

    expect(c.repo.get(queued.id)!.status).toBe('failed');
    expect(c.repo.get(queued.id)!.result).toContain('Source or recipient missing');
  });
});
