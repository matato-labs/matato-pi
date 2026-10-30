import { expect, test } from 'vitest';
import { join } from 'node:path';
import { sessionFixture } from './sessionsFixture.js';
import { openDatabase } from '../src/storage/database.js';
import { createSessionsRepository } from '../src/storage/sessionsRepository.js';

test('immediate claim tolerates lock exhaustion and reserves at most one turn across connections', async () => {
  const fixture = sessionFixture({ autoStart: false });
  const second = openDatabase(join(fixture.root, 'data.sqlite'));
  try {
    const session = await fixture.sessions.createGeneral({ start: false });
    const one = fixture.sessions.submitTurn(session.id, 'one', 'test', { message: 'one' });
    const two = fixture.sessions.submitTurn(session.id, 'two', 'test', { message: 'two' });
    fixture.database.sqlite.pragma('busy_timeout = 1');
    second.sqlite.exec('BEGIN IMMEDIATE');
    expect(fixture.repository.claim(one.id)).toBeNull();
    expect(fixture.repository.getTurn(one.id)?.status).toBe('queued');
    second.sqlite.exec('ROLLBACK');
    expect(fixture.repository.claim(one.id)?.status).toBe('dispatching');
    expect(createSessionsRepository(second.sqlite).claim(two.id)).toBeNull();
    expect(fixture.repository.getTurn(two.id)?.status).toBe('queued');
  } finally {
    second.close();
    await fixture.close();
  }
});

test('claim does not hide SQL failures and repository writes Ecto-compatible timestamp storage', async () => {
  const fixture = sessionFixture({ autoStart: false });
  try {
    const session = await fixture.sessions.createGeneral({ start: false });
    const turn = fixture.sessions.submitTurn(session.id, 'sql', 'test', { message: 'one' });
    fixture.database.sqlite.exec(
      "CREATE TRIGGER rejectClaim BEFORE UPDATE ON session_turns BEGIN SELECT RAISE(ABORT, 'claim rejected'); END",
    );
    expect(() => fixture.repository.claim(turn.id)).toThrow('claim rejected');
    expect(fixture.repository.getTurn(turn.id)?.status).toBe('queued');
    const stored = fixture.database.sqlite
      .prepare<[], { inserted_at: string }>('SELECT inserted_at FROM remote_sessions')
      .get()!;
    expect(stored.inserted_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    const storedTurn = fixture.database.sqlite
      .prepare<[], { inserted_at: string }>('SELECT inserted_at FROM session_turns')
      .get()!;
    expect(storedTurn.inserted_at).toMatch(/\.\d{6}$/);
    fixture.database.sqlite.exec('DROP TRIGGER rejectClaim');
  } finally {
    await fixture.close();
  }
});
