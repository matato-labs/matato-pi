import { expect, test } from 'vitest';

import type { Turn, TurnStatus } from '../src/domain/sessions/index.js';
import { createBotMessagesRepository } from '../src/storage/botMessagesRepository.js';
import { createSessionsRepository } from '../src/storage/sessionsRepository.js';
import { liveMessage, liveTurn } from '../src/storage/liveOwner.js';
import { botMessages } from '../src/storage/schema.js';
import { storageFixture } from './storageFixtures.js';

function fixture() {
  const database = storageFixture();
  const sessions = createSessionsRepository(database.sqlite);
  const messages = createBotMessagesRepository(database);
  const sender = database.agents.create({ name: 'Sender' });
  const peer = database.agents.create({ name: 'Peer' });
  const third = database.agents.create({ name: 'Third' });
  const source = sessions.forAgent(sender.id)!;
  const target = sessions.forAgent(peer.id)!;
  const nested = sessions.forAgent(third.id)!;
  const stamp = { inserted_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' };

  database.db
    .insert(botMessages)
    .values([
      {
        id: 'root',
        source_session_id: source.id,
        recipient_id: peer.id,
        session_id: target.id,
        generation: 'g',
        message: 'Private',
        status: 'completed',
        ...stamp,
      },
      {
        id: 'child',
        parent_id: 'root',
        source_session_id: target.id,
        recipient_id: third.id,
        session_id: nested.id,
        generation: 'g',
        message: 'Child',
        status: 'completed',
        ...stamp,
      },
      {
        id: 'grandchild',
        parent_id: 'child',
        source_session_id: nested.id,
        recipient_id: peer.id,
        session_id: target.id,
        generation: 'g',
        message: 'Grandchild',
        status: 'completed',
        ...stamp,
      },
      {
        id: 'keep',
        source_session_id: target.id,
        recipient_id: peer.id,
        session_id: target.id,
        generation: 'g',
        message: 'Keep',
        status: 'completed',
        ...stamp,
      },
    ])
    .run();

  const turn = (key: string, status: TurnStatus = 'queued') =>
    makeTurn(sessions, target.id, key, status);
  const hide = (id = sender.id) =>
    database.sqlite.prepare('UPDATE agents SET deleted_at=? WHERE id=?').run(stamp.updated_at, id);

  return {
    ...database,
    sessions,
    messages,
    sender,
    peer,
    third,
    source,
    target,
    nested,
    turn,
    hide,
  };
}

function makeTurn(
  sessions: ReturnType<typeof createSessionsRepository>,
  sessionId: string,
  key: string,
  status: TurnStatus,
): Turn {
  const stamp = { inserted_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' };
  const stored = sessions.enqueue({
    id: key,
    session_id: sessionId,
    source_key: key,
    source_kind: 'web',
    input: { message: key },
    status,
    result: null,
    response: null,
    error: null,
    started_at: null,
    ...stamp,
  });

  return status === 'completed'
    ? sessions.changeTurn(
        stored.id,
        {
          result: { role: 'assistant', content: 'Private answer', stopReason: 'stop' },
        },
        ['completed'],
      )!
    : stored;
}

test.each([
  'queued',
  'dispatching',
  'running',
  'waiting',
  'uncertain',
  'completed',
  'cancelled',
] as const)(
  'all turn reads hide %s cross-bot work and preserve retained source-key deduplication',
  (status) => {
    const f = fixture();
    const hidden = [f.turn('bot-message:root', status), f.turn('bot-result:grandchild')];
    const kept = f.turn('web:keep');
    const before = f.sqlite.prepare('SELECT * FROM session_turns ORDER BY id').all();

    expect(f.sessions.getTurn(hidden[0]!.id)).not.toBeNull();
    if (status === 'completed') expect(f.sessions.unreadAgentIds()).toContain(f.peer.id);
    f.hide();

    for (const turn of hidden) {
      expect(f.sessions.getTurn(turn.id)).toBeNull();
      expect(f.sessions.bySource(turn.source_key)).toBeNull();
      expect(f.sessions.claim(turn.id)).toBeNull();
      expect(f.sessions.changeTurn(turn.id, { status: 'queued' }, [status, 'queued'])).toBeNull();
      expect(() => f.sessions.enqueue({ ...turn, id: `retry:${turn.id}` })).toThrow(
        'Turn source is not visible',
      );
    }
    expect(() => f.turn('bot-result:root')).toThrow('Turn source is not visible');
    expect(f.sessions.turns()).toEqual([kept]);
    expect(f.sessions.turns(f.target.id)).toEqual([kept]);
    expect(f.sessions.pendingTurns()).toEqual([kept]);
    expect(f.sessions.pendingTurns(f.target.id)).toEqual([kept]);
    expect(f.sessions.queuedWebMessages(f.target.id)).toEqual(['web:keep']);
    expect(f.sessions.bySource(kept.source_key)).toEqual(kept);
    expect(f.sessions.enqueue({ ...kept, id: 'duplicate' })).toEqual(kept);
    expect(f.sessions.get(f.target.id)?.unread_turn_ids).toEqual([]);
    expect(f.sessions.unreadAgentIds()).toEqual([]);
    expect(
      f.sessions.markRead(
        f.target.id,
        hidden.map((turn) => turn.id),
      ),
    ).toBe(false);
    expect(f.sqlite.prepare('SELECT * FROM session_turns ORDER BY id').all()).toEqual(before);
    expect(f.sqlite.prepare('SELECT id FROM bot_messages').all()).toHaveLength(4);
    expect(f.sqlite.pragma('foreign_key_check')).toEqual([]);
  },
);

test.each(['source', 'recipient', 'execution'] as const)(
  'ancestor %s ownership hides nested descendants without changing rows',
  (owner) => {
    const f = fixture();

    if (owner === 'execution') {
      f.sqlite
        .prepare('UPDATE bot_messages SET source_session_id=?, recipient_id=? WHERE id=?')
        .run(f.nested.id, f.third.id, 'root');
    }
    if (owner !== 'source') {
      f.sqlite
        .prepare(
          "UPDATE bot_messages SET source_session_id=?, recipient_id=?, session_id=? WHERE id != 'root'",
        )
        .run(f.nested.id, f.third.id, f.nested.id);
    }
    const before = f.sqlite.prepare('SELECT * FROM bot_messages ORDER BY id').all();

    f.hide(owner === 'source' ? f.sender.id : f.peer.id);
    for (const id of ['root', 'child', 'grandchild']) expect(f.messages.get(id)).toBeNull();
    expect(f.messages.list({ parentId: 'child' })).toEqual([]);
    expect(f.sqlite.prepare('SELECT * FROM bot_messages ORDER BY id').all()).toEqual(before);
    expect(f.messages.list().map((row) => row.id)).toEqual(['keep']);
  },
);

test('50k retained messages use indexed candidate/ancestor lookups, including turn predicates', () => {
  const f = fixture();

  f.sqlite
    .prepare(`
    WITH RECURSIVE numbers(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM numbers WHERE n<49999)
    INSERT INTO bot_messages (id,parent_id,source_session_id,recipient_id,generation,message,status,inserted_at,updated_at)
    SELECT 'history:'||n, CASE WHEN n%10=0 THEN NULL ELSE 'history:'||(n-1) END,
      ?, ?, 'g', 'Retained', 'completed', '2026-01-01', '2026-01-01' FROM numbers
  `)
    .run(f.source.id, f.peer.id);
  const turn = f.turn('bot-message:history:49999');
  const queries: Array<[string, string]> = [
    [`SELECT * FROM bot_messages WHERE id=? AND ${liveMessage}`, 'history:49999'],
    [`SELECT * FROM session_turns WHERE id=? AND ${liveTurn('session_turns')}`, turn.id],
    [
      `SELECT * FROM session_turns WHERE source_key=? AND ${liveTurn('session_turns')}`,
      turn.source_key,
    ],
  ];
  const plans = queries.map(([sql, id]) =>
    f.sqlite.prepare<[string], { detail: string }>(`EXPLAIN QUERY PLAN ${sql}`).all(id),
  );

  for (const plan of plans) {
    const scans = plan.map((row) => row.detail).filter((detail) => detail.startsWith('SCAN '));

    // Only the bounded ancestor working set and its constant seed may be scanned.
    expect(
      scans.every((detail) => /^SCAN (ancestors|CONSTANT ROW)$/.test(detail)),
      JSON.stringify(plan),
    ).toBe(true);
    expect(plan.some((row) => /SEARCH parent USING INDEX .* \(id=\?\)/.test(row.detail))).toBe(
      true,
    );
    expect(
      plan.some((row) => /SEARCH message_owner USING INDEX .* \(id=\?\)/.test(row.detail)),
    ).toBe(true);
    expect(plan.some((row) => /SEARCH live_owner USING INTEGER PRIMARY KEY/.test(row.detail))).toBe(
      true,
    );
    expect(
      plan.some((row) => /SEARCH live_session USING INDEX .* \(id=\?\)/.test(row.detail)),
    ).toBe(true);
  }
  expect(f.messages.get('history:49999')).not.toBeNull();
  f.hide();
  expect(f.messages.get('history:49999')).toBeNull();
  expect(f.messages.get('keep')).not.toBeNull();
  expect(f.sessions.getTurn(turn.id)).toBeNull();
  expect(f.sqlite.prepare('SELECT count(*) AS count FROM bot_messages').get()).toEqual({
    count: 50004,
  });
});

test('parent cycles terminate and still enforce owner checks', () => {
  const f = fixture();

  f.sqlite.prepare('UPDATE bot_messages SET parent_id=? WHERE id=?').run('grandchild', 'root');
  expect(f.messages.get('grandchild')?.id).toBe('grandchild');
  f.hide();
  for (const id of ['root', 'child', 'grandchild']) expect(f.messages.get(id)).toBeNull();
  expect(f.messages.get('keep')?.id).toBe('keep');
  expect(f.messages.get('missing')).toBeNull();
});
