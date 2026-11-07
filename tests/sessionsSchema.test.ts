import Database from 'better-sqlite3';

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { openDatabase } from '../src/storage/database.ts';

test('the former multi-session schema is rejected without changing its session records', () => {
  const directory = mkdtempSync(join(tmpdir(), 'oldSessions'));
  const path = join(directory, 'database.sqlite');
  const legacy = new Database(path);

  legacy.exec(
    'CREATE TABLE remote_sessions (id TEXT PRIMARY KEY, name TEXT, agent_id INTEGER, source TEXT, status TEXT, inserted_at TEXT, updated_at TEXT)',
  );
  legacy.exec(
    "INSERT INTO remote_sessions(id,name,source,status,inserted_at,updated_at) VALUES('legacyBotless','Legacy','general','idle','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')",
  );
  legacy.close();

  try {
    expect(() => openDatabase(path)).toThrow(/remote_sessions/);

    const unchanged = new Database(path, { readonly: true });

    try {
      expect(unchanged.prepare('SELECT id,agent_id FROM remote_sessions').all()).toEqual([
        { id: 'legacyBotless', agent_id: null },
      ]);
    } finally {
      unchanged.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('session ownership is mandatory and unique even when history is archived', () => {
  const database = openDatabase(':memory:');

  try {
    database.sqlite.exec(
      "INSERT INTO agents(id,name,inserted_at,updated_at) VALUES(1,'Bot','now','now')",
    );

    const insert = database.sqlite.prepare(
      'INSERT INTO remote_sessions(id,name,agent_id,source,status,archived_at,inserted_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
    );

    expect(() =>
      insert.run('botless', 'Invalid', null, 'general', 'idle', null, 'now', 'now'),
    ).toThrow(/NOT NULL/);

    insert.run('original', 'Bot', 1, 'general', 'idle', '2026-01-01T00:00:00.000Z', 'now', 'now');

    expect(() => insert.run('duplicate', 'Bot', 1, 'general', 'idle', null, 'now', 'now')).toThrow(
      /UNIQUE/,
    );
    expect(database.sqlite.prepare('SELECT id FROM remote_sessions').all()).toEqual([
      { id: 'original' },
    ]);

    const indexes = database.sqlite
      .prepare<[], { name: string; unique: number }>('PRAGMA index_list(channel_bindings)')
      .all();

    expect(
      indexes.find((index) => index.name === 'channel_bindings_session_id_index')?.unique,
    ).toBe(0);
  } finally {
    database.close();
  }
});
