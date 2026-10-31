import { expect, it, vi } from 'vitest';

import {
  createBotMessages,
  type BotMessagesDependencies,
} from '../src/domain/botMessages/index.js';
import { fixture } from './botMessagesFixture.js';

it('keeps a running continuation attached when a newer child result is queued', async () => {
  const c = fixture();

  for (const id of [4, 5])
    c.profiles.set(id, { id, name: `Bot ${id}`, model: null, archivedAt: null });

  const parent = await c.send('parent', { reply: 'none' });

  await c.service.tick();
  c.sessions.startTurn(`bot-message:${parent.messageId}`);

  const source = c.repo.get(parent.messageId)!.sessionId!;
  const children = (await c.service.sendMessage(source, { bot_ids: ['3', '4'], message: 'child' }))
    .messages;

  c.sessions.finish(`bot-message:${parent.messageId}`);
  await c.service.tick();

  for (const child of children) await c.complete(child.messageId);

  const first = c.sessions.turnBySource(`bot-result:${children[0]!.messageId}`)!;
  const later = c.sessions.turnBySource(`bot-result:${children[1]!.messageId}`)!;

  c.sessions.startTurn(first.sourceKey);

  expect(later.status).toBe('queued');
  expect(later.insertedAt > first.insertedAt).toBe(true);

  const before = c.repo.list();
  const submitted = [...c.sessions.submitted];
  const onMessageQueued = vi.fn();
  const service = createBotMessages({ ...c.dependencies, onMessageQueued });

  await expect(
    service.sendMessage(source, { bot_ids: ['1'], message: 'ancestor request' }),
  ).rejects.toThrow('ancestor');
  expect(c.repo.list()).toEqual(before);
  expect(onMessageQueued).not.toHaveBeenCalled();

  const descendant = (
    await service.sendMessage(source, { bot_ids: ['5'], message: 'new descendant' })
  ).messages[0]!;

  expect(onMessageQueued).toHaveBeenCalledExactlyOnceWith(c.repo.get(descendant.messageId), first);
  expect(descendant.parentId).toBe(parent.messageId);
  expect(c.repo.list({ parentId: null })).toHaveLength(1);
  expect(c.sessions.submitted).toEqual(submitted);
  expect(c.sessions.turnBySource(first.sourceKey)).toMatchObject({
    id: first.id,
    status: 'running',
  });
  expect(c.sessions.turnBySource(later.sourceKey)).toMatchObject({
    id: later.id,
    status: 'queued',
  });
});

it('reserves only new reply-enabled children with the admitted source turn inside the transaction', async () => {
  const c = fixture();

  c.sessions.submitTurn(
    'source',
    { message: 'channel request' },
    { key: 'channel:1', kind: 'channel' },
  );
  c.sessions.startTurn('channel:1');
  c.sessions.submitTurn('source', { message: 'later request' }, { key: 'web:2', kind: 'web' });

  const activeTurn = vi.spyOn(c.sessions, 'activeTurn');
  const onMessageQueued = vi.fn<NonNullable<BotMessagesDependencies['onMessageQueued']>>(
    (message, sourceTurn) => {
      expect(c.database.sqlite.inTransaction).toBe(true);
      expect(c.repo.get(message.id)).toEqual(message);
      expect(sourceTurn).toBe(c.sessions.turnBySource('channel:1'));
    },
  );
  const service = createBotMessages({ ...c.dependencies, onMessageQueued });
  const params = { bot_ids: ['2'], message: 'child' };
  const first = (await service.sendMessage('source', params)).messages[0]!;

  expect((await service.sendMessage('source', params)).messages[0]!.messageId).toBe(
    first.messageId,
  );

  await service.sendMessage('source', { bot_ids: ['3'], message: 'one way', reply: 'none' });

  expect(onMessageQueued).toHaveBeenCalledExactlyOnceWith(
    c.repo.get(first.messageId),
    c.sessions.turnBySource('channel:1'),
  );
  expect(activeTurn).toHaveBeenCalledTimes(3);
  expect(c.sessions.submitted.map((turn) => turn.key)).toEqual(['channel:1', 'web:2']);
});

it('rolls back admission when a synchronous continuation reservation fails', async () => {
  const c = fixture();

  c.sessions.submitTurn('source', { message: 'request' }, { key: 'web:1', kind: 'web' });
  c.sessions.startTurn('web:1');

  const service = createBotMessages({
    ...c.dependencies,
    onMessageQueued: (message) => {
      expect(c.database.sqlite.inTransaction).toBe(true);
      expect(c.repo.get(message.id)).toEqual(message);

      throw new Error('Reservation failed');
    },
  });

  await expect(service.sendMessage('source', { bot_ids: ['2'], message: 'child' })).rejects.toThrow(
    'Reservation failed',
  );
  expect(c.repo.list()).toEqual([]);
  expect(c.sessions.submitted.map((turn) => turn.key)).toEqual(['web:1']);
});

it('does not admit reply-enabled messages without a durable source turn when reservations are required', async () => {
  const c = fixture();
  const onMessageQueued = vi.fn();
  const service = createBotMessages({ ...c.dependencies, onMessageQueued });

  await expect(service.sendMessage('source', { bot_ids: ['2'], message: 'child' })).rejects.toThrow(
    'durable active source turn',
  );
  expect(c.repo.list()).toEqual([]);
  expect(onMessageQueued).not.toHaveBeenCalled();
});

it.each(['missing', 'dispatching', 'uncertain', 'unowned'] as const)(
  'rejects %s source ownership instead of creating a new root',
  async (ownership) => {
    const c = fixture();
    const parent = await c.send('parent');

    await c.service.tick();
    c.sessions.startTurn(`bot-message:${parent.messageId}`);

    const turn = c.sessions.turnBySource(`bot-message:${parent.messageId}`)!;

    if (ownership === 'missing') vi.spyOn(c.sessions, 'activeTurn').mockReturnValue(null);
    else if (ownership === 'unowned') turn.sourceKey = 'bot-message:missing';
    else turn.status = ownership;

    const before = c.repo.list();
    const onMessageQueued = vi.fn();
    const service = createBotMessages({ ...c.dependencies, onMessageQueued });

    await expect(
      service.sendMessage(turn.sessionId, { bot_ids: ['3'], message: 'child' }),
    ).rejects.toThrow('ownership');
    expect(c.repo.list()).toEqual(before);
    expect(onMessageQueued).not.toHaveBeenCalled();
  },
);

it.each(['wrong-source', 'parentless', 'inactive-owner', 'wrong-owner-session', 'bad-key'])(
  'rejects %s continuation ownership without creating a new root or reservation',
  async (ownership) => {
    const c = fixture();
    const owner = c.row({
      sessionId: ownership === 'wrong-owner-session' ? 'elsewhere' : 'source',
      status: ownership === 'inactive-owner' ? 'completed' : 'running',
    });
    const child = c.row({
      parentId: ownership === 'parentless' ? null : owner.id,
      sourceSessionId: ownership === 'wrong-source' ? 'elsewhere' : 'source',
      recipientId: 2,
      status: 'completed',
    });
    const key = ownership === 'bad-key' ? 'invalid' : `bot-result:${child.id}`;

    c.sessions.submitTurn('source', { message: 'report' }, { key, kind: 'bot_result' });
    c.sessions.startTurn(key);

    const before = c.repo.list();
    const onMessageQueued = vi.fn();
    const service = createBotMessages({ ...c.dependencies, onMessageQueued });

    await expect(
      service.sendMessage('source', { bot_ids: ['3'], message: 'child' }),
    ).rejects.toThrow('ownership');
    expect(c.repo.list()).toEqual(before);
    expect(onMessageQueued).not.toHaveBeenCalled();
  },
);

it('keeps a root continuation in its original tree', async () => {
  const c = fixture();
  const first = await c.send('first child');

  await c.service.tick();
  await c.complete(first.messageId);
  c.sessions.startTurn(`bot-result:${first.messageId}`);

  const next = await c.send('next child', { bot_ids: ['3'] });

  expect(next.parentId).toBe(first.parentId);
  expect(c.repo.list({ parentId: null })).toHaveLength(1);
});

it('fences generation changes during the active source lookup before any reservation', async () => {
  const c = fixture();

  c.sessions.submitTurn('source', { message: 'request' }, { key: 'web:1', kind: 'web' });
  c.sessions.startTurn('web:1');

  const onMessageQueued = vi.fn();

  vi.spyOn(c.sessions, 'activeTurn').mockImplementation((id) => {
    c.sessions.contexts.get(id)!.generation = 'new generation';

    return c.sessions.turnBySource('web:1');
  });

  const service = createBotMessages({ ...c.dependencies, onMessageQueued });

  await expect(service.sendMessage('source', { bot_ids: ['2'], message: 'child' })).rejects.toThrow(
    'generation changed',
  );
  expect(c.repo.list()).toEqual([]);
  expect(onMessageQueued).not.toHaveBeenCalled();
});
