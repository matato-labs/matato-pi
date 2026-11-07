import { expect, test, vi } from 'vitest';

import { join } from 'node:path';

import type { Message, TurnStatus } from '../src/domain/sessions/index.ts';
import { openDatabase } from '../src/storage/database.ts';
import { createSessionsRepository } from '../src/storage/sessionsRepository.ts';
import { sessionFixture } from './sessionsFixture.ts';

test('only completed visible answers are unread and read state survives a second connection', async () => {
  const fixture = sessionFixture({ autoStart: false });

  try {
    const session = await fixture.sessions.create({ start: false });
    const other = await fixture.sessions.create({ start: false });
    const cases: Array<{ status: TurnStatus; result: Message | null; unread: boolean }> = [
      { status: 'completed', result: { role: 'assistant', content: 'Answer' }, unread: true },
      {
        status: 'completed',
        result: { role: 'assistant', content: [{ type: 'text', text: 'Answer' }] },
        unread: true,
      },
      { status: 'completed', result: { role: 'assistant', content: ' \n\t' }, unread: false },
      {
        status: 'completed',
        result: {
          role: 'assistant',
          content: [
            { type: 'text', text: '' },
            { type: 'thinking', thinking: 'Hidden' },
          ],
        },
        unread: false,
      },
      {
        status: 'completed',
        result: {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'tool', name: 'read', arguments: {} }],
        },
        unread: false,
      },
      { status: 'completed', result: null, unread: false },
      { status: 'completed', result: { role: 'user', content: 'Not an answer' }, unread: false },
      { status: 'failed', result: { role: 'assistant', content: 'Failed' }, unread: false },
      { status: 'running', result: { role: 'assistant', content: 'Partial' }, unread: false },
    ];
    const unread: Array<string> = [];
    const turns = cases.map((value, index) => {
      const turn = fixture.sessions.submitTurn(session.id, `case:${index}`, 'test', {
        message: 'Question',
      });

      fixture.repository.changeTurn(turn.id, { status: value.status, result: value.result }, [
        'queued',
      ]);
      if (value.unread) unread.push(turn.id);

      return turn;
    });
    const foreign = fixture.sessions.submitTurn(other.id, 'foreign', 'test', {
      message: 'Other question',
    });

    fixture.repository.changeTurn(
      foreign.id,
      { status: 'completed', result: { role: 'assistant', content: 'Other answer' } },
      ['queued'],
    );
    fixture.sessions.archive(session.id);

    expect(fixture.sessions.get(session.id)?.unread_turn_ids.sort()).toEqual([...unread].sort());
    expect(fixture.sessions.unreadAgentIds()).toEqual([session.agent_id, other.agent_id]);
    expect(
      fixture.repository.markRead(session.id, [
        unread[0]!,
        unread[0]!,
        foreign.id,
        ...turns.slice(2).map((turn) => turn.id),
        'absent',
      ]),
    ).toBe(true);
    expect(fixture.repository.markRead(session.id, [unread[0]!])).toBe(false);
    expect(fixture.sessions.get(session.id)?.unread_turn_ids).toEqual([unread[1]]);
    expect(fixture.sessions.get(other.id)?.unread_turn_ids).toEqual([foreign.id]);

    const readAt = fixture.database.sqlite.prepare<[string], { read_at: string | null }>(
      'SELECT read_at FROM session_turns WHERE id=?',
    );
    const firstRead = readAt.get(unread[0]!)!.read_at;

    expect(firstRead).toMatch(/^\d{4}-.*Z$/);
    expect(readAt.get(turns[8]!.id)!.read_at).toBeNull();

    const second = openDatabase(join(fixture.root, 'data.sqlite'));

    try {
      const repository = createSessionsRepository(second.sqlite);

      expect(repository.get(session.id)?.unread_turn_ids).toEqual([unread[1]]);
      expect(repository.markRead(session.id, unread)).toBe(true);
      expect(repository.markRead(session.id, unread)).toBe(false);
      expect(readAt.get(unread[0]!)!.read_at).toBe(firstRead);
      expect(repository.unreadAgentIds()).toEqual([other.agent_id]);
      repository.changeTurn(turns[8]!.id, { status: 'completed' });
      expect(repository.get(session.id)?.unread_turn_ids).toEqual([turns[8]!.id]);
    } finally {
      second.close();
    }
  } finally {
    await fixture.close();
  }
});

test('runtime completion updates catalog unread state and acknowledgement clears it', async () => {
  const fixture = sessionFixture();

  try {
    const session = await fixture.sessions.create();
    const observed: Array<Array<string>> = [];
    const changed = vi.fn(() => {
      observed.push(fixture.sessions.get(session.id)!.unread_turn_ids);
    });
    const unsubscribe = fixture.sessions.subscribeCatalog(changed);
    const turn = fixture.sessions.submitTurn(session.id, 'answer', 'test', { message: 'done' });

    expect((await fixture.sessions.waitTurn(turn.id)).status).toBe('completed');
    expect(observed).toContainEqual([turn.id]);
    expect(fixture.sessions.unreadAgentIds()).toEqual([session.agent_id]);
    expect(fixture.sessions.markRead(session.id, [turn.id]).unread_turn_ids).toEqual([]);
    expect(observed.at(-1)).toEqual([]);
    expect(fixture.sessions.unreadAgentIds()).toEqual([]);
    unsubscribe();
  } finally {
    await fixture.close();
  }
});
