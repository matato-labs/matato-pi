import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { openDatabase } from '../src/storage/database.js';
import { createBotMessagesRepository } from '../src/storage/botMessagesRepository.js';
import { createBotMessages } from '../src/domain/botMessages/index.js';
import { fixture, SessionFixture } from './botMessagesFixture.js';

it('uses snake_case columns and transactionally rolls back partially admitted trees', () => {
  const c = fixture();
  const root = c.row();
  const message = c.row({
    parentId: root.id,
    recipientId: 2,
    started: true,
    status: 'completed',
    result: 'answer',
    deliveryStatus: 'consumed',
  });
  const raw = c.database.sqlite
    .prepare<
      [string],
      {
        parent_id: string;
        source_session_id: string;
        recipient_id: number;
        started: number;
        delivery_status: string;
      }
    >(
      'SELECT parent_id,source_session_id,recipient_id,started,delivery_status FROM bot_messages WHERE id=?',
    )
    .get(message.id);

  expect(raw).toEqual({
    parent_id: root.id,
    source_session_id: 'source',
    recipient_id: 2,
    started: 1,
    delivery_status: 'consumed',
  });
  expect(
    c.repo.list({
      sourceSessionId: 'source',
      generation: 'generation1',
      parentId: root.id,
      recipientId: 2,
      sessionId: 'source',
      threadMode: 'new',
      statuses: ['completed'],
      deliveryStatuses: ['consumed'],
      childrenOnly: true,
    }),
  ).toEqual([message]);
  expect(c.repo.list({ statuses: [] })).toEqual([]);
  expect(() =>
    c.repo.transaction(() => {
      c.row({ parentId: root.id });
      c.repo.update(message.id, { status: 'failed', result: 'rollback' });

      throw new Error('Rejected batch');
    }),
  ).toThrow('Rejected batch');
  expect(c.repo.list()).toEqual([root, message]);
});

it('reopens a file-backed ledger and resumes pending delivery without replaying uncertain work', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'botMessages'));
  const path = join(directory, 'ledger.sqlite');
  const c = fixture();
  const root = c.row();
  const pending = c.row({
    parentId: root.id,
    recipientId: 2,
    sessionId: null,
    status: 'completed',
    result: 'durable',
    deliveryStatus: 'pending',
  });
  const uncertain = c.row({
    parentId: root.id,
    recipientId: 3,
    sessionId: null,
    status: 'completed',
    result: 'may have sent',
    deliveryStatus: 'sending',
  });
  const first = openDatabase(path);
  const repository = createBotMessagesRepository(first);

  c.repo.list().forEach((row) => repository.insert(row));
  first.close();

  const reopened = openDatabase(path);
  const recovered = createBotMessagesRepository(reopened);
  const sessions = new SessionFixture(c.dependencies.now);
  const service = createBotMessages({ ...c.dependencies, repository: recovered, sessions });

  try {
    expect(recovered.get(pending.id)).toEqual(pending);

    await service.start();

    expect(recovered.get(pending.id)!.deliveryStatus).toBe('consumed');
    expect(recovered.get(uncertain.id)!.deliveryStatus).toBe('uncertain');
    expect(sessions.submitted.map((call) => call.key)).toEqual([`bot-result:${pending.id}`]);

    await service.tick();

    expect(sessions.submitted).toHaveLength(1);
  } finally {
    await service.stop();
    reopened.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
