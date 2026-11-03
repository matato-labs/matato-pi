import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { expect, test } from 'vitest';

import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { openDatabase } from '../src/storage/database.js';
import { createSessionsRepository } from '../src/storage/sessionsRepository.js';
import { temporaryDirectory } from './storageFixtures.js';

test('incremental migration backfills completed answers once and leaves future answers unread', () => {
  const root = temporaryDirectory();
  const migrations = join(root, 'migrations');

  cpSync(resolve('src/storage/migrations'), migrations, { recursive: true });

  const journalPath = join(migrations, 'meta/_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: Array<{ idx: number }>;
  };

  journal.entries = journal.entries.filter((entry) => entry.idx < 2);
  writeFileSync(journalPath, JSON.stringify(journal));

  const path = join(root, 'old.sqlite3');
  const sqlite = new Database(path);
  const timestamp = '2026-01-01T00:00:00.123Z';

  try {
    migrate(drizzle(sqlite), { migrationsFolder: migrations });
    sqlite
      .prepare('INSERT INTO agents (id,name,inserted_at,updated_at) VALUES (1,?,?,?)')
      .run('Bot', timestamp, timestamp);
    sqlite
      .prepare(
        'INSERT INTO remote_sessions (id,name,agent_id,status,inserted_at,updated_at) VALUES (?,?,1,?,?,?)',
      )
      .run('oldSession', 'History', 'settled', timestamp, timestamp);

    const insert = sqlite.prepare(
      "INSERT INTO session_turns (id,session_id,source_key,source_kind,input,status,result,inserted_at,updated_at) VALUES (?,'oldSession',?,'test','{\"message\":\"question\"}',?,?,?,?)",
    );

    for (const status of ['completed', 'failed', 'queued']) {
      insert.run(
        status,
        status,
        status,
        JSON.stringify({ role: 'assistant', content: 'Saved answer' }),
        timestamp,
        timestamp,
      );
    }

    insert.run('empty', 'empty', 'completed', null, timestamp, timestamp);
  } finally {
    sqlite.close();
  }

  const upgraded = openDatabase(path);

  try {
    expect(upgraded.sqlite.prepare('SELECT name,bot_group_id,is_main FROM agents').all()).toEqual([
      { name: 'Bot', bot_group_id: null, is_main: 0 },
    ]);

    const rows = upgraded.sqlite.prepare('SELECT id,read_at FROM session_turns ORDER BY id').all();

    expect(rows).toEqual([
      { id: 'completed', read_at: timestamp },
      { id: 'empty', read_at: null },
      { id: 'failed', read_at: null },
      { id: 'queued', read_at: null },
    ]);
    expect(createSessionsRepository(upgraded.sqlite).get('oldSession')?.unread_turn_ids).toEqual(
      [],
    );
    upgraded.sqlite.prepare("UPDATE session_turns SET status='completed' WHERE id='queued'").run();
  } finally {
    upgraded.close();
  }

  const reopened = openDatabase(path);

  try {
    expect(reopened.sqlite.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(
      readMigrationFiles({ migrationsFolder: 'src/storage/migrations' }).length,
    );
    expect(createSessionsRepository(reopened.sqlite).get('oldSession')?.unread_turn_ids).toEqual([
      'queued',
    ]);
    expect(
      reopened.sqlite.prepare("SELECT result FROM session_turns WHERE id='completed'").get(),
    ).toEqual({ result: JSON.stringify({ role: 'assistant', content: 'Saved answer' }) });
  } finally {
    reopened.close();
  }
});
