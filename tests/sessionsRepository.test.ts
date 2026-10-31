import { expect, test } from 'vitest';

import { join } from 'node:path';

import { sessionFixture } from './sessionsFixture.js';
import { openDatabase } from '../src/storage/database.js';
import { createSessionsRepository } from '../src/storage/sessionsRepository.js';

test('immediate claim tolerates lock exhaustion and reserves at most one turn across connections', async () => {
  const fixture = sessionFixture({ autoStart: false });
  const second = openDatabase(join(fixture.root, 'data.sqlite'));

  try {
    const session = await fixture.sessions.create({ start: false });
    const one = fixture.sessions.submitTurn(session.id, 'one', 'test', {
      message: 'one',
    });
    const two = fixture.sessions.submitTurn(session.id, 'two', 'test', {
      message: 'two',
    });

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

test('claim does not hide SQL failures and repository stores ISO UTC timestamps without losing milliseconds', async () => {
  const timestamp = '2026-07-17T12:34:56.123Z';
  const fixture = sessionFixture({
    autoStart: false,
    now: () => new Date(timestamp),
  });

  try {
    const session = await fixture.sessions.create({ start: false });
    const turn = fixture.sessions.submitTurn(session.id, 'sql', 'test', {
      message: 'one',
    });

    fixture.database.sqlite.exec(
      "CREATE TRIGGER rejectClaim BEFORE UPDATE ON session_turns BEGIN SELECT RAISE(ABORT, 'claim rejected'); END",
    );

    expect(() => fixture.repository.claim(turn.id)).toThrow('claim rejected');
    expect(fixture.repository.getTurn(turn.id)?.status).toBe('queued');

    const stored = fixture.database.sqlite
      .prepare<[], { inserted_at: string }>('SELECT inserted_at FROM remote_sessions')
      .get()!;

    expect(stored.inserted_at).toBe(session.created_at);
    expect(session.created_at).toMatch(/T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    const storedTurn = fixture.database.sqlite
      .prepare<[], { inserted_at: string }>('SELECT inserted_at FROM session_turns')
      .get()!;

    expect(storedTurn.inserted_at).toBe(timestamp);
    expect(turn.inserted_at).toBe(timestamp);

    fixture.database.sqlite.exec('DROP TRIGGER rejectClaim');
    fixture.repository.update(session.id, {
      pinned_at: timestamp,
      archived_at: timestamp,
      last_activity_at: timestamp,
      status: 'working',
    });
    fixture.repository.markInterrupted();

    const storedSession = fixture.database.sqlite
      .prepare<
        [],
        {
          pinned_at: string;
          archived_at: string;
          last_activity_at: string;
          updated_at: string;
        }
      >('SELECT pinned_at, archived_at, last_activity_at, updated_at FROM remote_sessions')
      .get()!;

    expect(storedSession).toMatchObject({
      pinned_at: timestamp,
      archived_at: timestamp,
      last_activity_at: timestamp,
    });
    expect(storedSession.updated_at).toMatch(/T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    const claimed = fixture.repository.claim(turn.id)!;

    expect(claimed.updated_at).toMatch(/T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    fixture.repository.changeTurn(turn.id, {
      status: 'running',
      started_at: timestamp,
    });

    const storedStarted = fixture.database.sqlite
      .prepare<[], { started_at: string; updated_at: string }>(
        'SELECT started_at, updated_at FROM session_turns',
      )
      .get()!;

    expect(storedStarted.started_at).toBe(timestamp);
    expect(storedStarted.updated_at).toMatch(/T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  } finally {
    await fixture.close();
  }
});
