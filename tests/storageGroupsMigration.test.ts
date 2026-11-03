import Database from 'better-sqlite3';
import { readMigrationFiles } from 'drizzle-orm/migrator';

import { join } from 'node:path';

import { expect, test } from 'vitest';

import { openDatabase } from '../src/storage/database.js';
import { temporaryDirectory } from './storageFixtures.js';

test('group migration preserves existing bot sessions, queued work, and settings', () => {
  const path = join(temporaryDirectory(), 'beforeGroups.sqlite3');
  const previous = new Database(path);
  const migrations = readMigrationFiles({ migrationsFolder: 'src/storage/migrations' });

  previous.exec('PRAGMA foreign_keys = ON');
  previous.exec(
    'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC)',
  );

  for (const migration of migrations.slice(0, -1)) {
    previous.transaction(() => {
      for (const statement of migration.sql) previous.exec(statement);
      previous
        .prepare('INSERT INTO __drizzle_migrations (hash,created_at) VALUES (?,?)')
        .run(migration.hash, migration.folderMillis);
    })();
  }

  previous.exec(`
    INSERT INTO bot_groups (id,name) VALUES (1,'Existing bot group');
    INSERT INTO agents (id,name,instructions,bot_group_id,is_main,inserted_at,updated_at)
      VALUES (1,'Existing bot','Keep instructions',1,1,'2026-01-01','2026-01-01');
    INSERT INTO remote_sessions (id,name,agent_id,status,session_file,inserted_at,updated_at)
      VALUES ('standing','Existing history',1,'stopped','/retained/history.jsonl','2026-01-01','2026-01-01');
    INSERT INTO session_turns (id,session_id,source_key,source_kind,input,status,inserted_at,updated_at)
      VALUES ('queued','standing','preserve-work','web','{"message":"Keep queued work"}','queued','2026-01-01','2026-01-01');
    INSERT INTO configuration (key,value,inserted_at,updated_at)
      VALUES ('keep','existing setting','2026-01-01','2026-01-01');
  `);
  previous.close();

  const upgraded = openDatabase(path);

  try {
    expect(
      upgraded.sqlite.prepare('SELECT name,instructions,bot_group_id,is_main FROM agents').all(),
    ).toEqual([
      { name: 'Existing bot', instructions: 'Keep instructions', bot_group_id: 1, is_main: 1 },
    ]);
    expect(upgraded.sqlite.prepare('SELECT * FROM bot_groups').all()).toEqual([
      { id: 1, name: 'Existing bot group' },
    ]);
    expect(
      upgraded.sqlite.prepare('SELECT id,agent_id,session_file FROM remote_sessions').all(),
    ).toEqual([{ id: 'standing', agent_id: 1, session_file: '/retained/history.jsonl' }]);
    expect(
      upgraded.sqlite.prepare('SELECT source_key,input,status FROM session_turns').all(),
    ).toEqual([
      { source_key: 'preserve-work', input: '{"message":"Keep queued work"}', status: 'queued' },
    ]);
    expect(
      upgraded.sqlite.prepare("SELECT value FROM configuration WHERE key='keep'").get(),
    ).toEqual({ value: 'existing setting' });
    expect(upgraded.sqlite.prepare('SELECT * FROM groups').all()).toEqual([]);
    expect(upgraded.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    upgraded.close();
  }
});
