import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

import { createAgentsRepository } from '../src/storage/agentsRepository.ts';
import { createAgentDeletionRepository } from '../src/storage/agentDeletionRepository.ts';
import { openDatabase } from '../src/storage/database.ts';
import { temporaryDirectory } from './storageFixtures.ts';

test('0005 upgrades a populated 0004 database and preserves soft deletion across reopen', () => {
  const root = temporaryDirectory();
  const migrations = join(root, 'migrations');

  cpSync(resolve('src/storage/migrations'), migrations, { recursive: true });
  const journalPath = join(migrations, 'meta/_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: Array<{ idx: number }>;
  };

  journal.entries = journal.entries.filter((entry) => entry.idx < 5);
  writeFileSync(journalPath, JSON.stringify(journal));
  const path = join(root, 'previous.sqlite3');
  const previous = new Database(path);

  try {
    migrate(drizzle(previous), { migrationsFolder: migrations });
    previous.exec(
      "INSERT INTO agents (name,archived_at,inserted_at,updated_at) VALUES ('Legacy','2026-01-01','2026-01-01','2026-01-01')",
    );
    previous.exec(`INSERT INTO remote_sessions
      (id,name,session_file,pi_session_id,agent_id,status,inserted_at,updated_at)
      VALUES ('saved','Saved session','/retained/session.jsonl','pi-saved',1,'idle','2026-01-01','2026-01-01')`);
    previous.exec(`INSERT INTO session_turns
      (id,session_id,source_key,source_kind,input,status,result,response,inserted_at,updated_at)
      VALUES ('turn','saved','source','test','{"message":"question"}','completed','{"answer":"saved"}','Saved answer','2026-01-01','2026-01-01')`);
    const originalAgents = previous
      .prepare<[], Record<string, string | number | null>>('SELECT * FROM agents')
      .all();
    const originalSessions = previous.prepare('SELECT * FROM remote_sessions').all();
    const originalTurns = previous.prepare('SELECT * FROM session_turns').all();

    expect(previous.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(5);
    previous.close();
    const upgraded = openDatabase(path);

    try {
      const agents = createAgentsRepository(upgraded);
      const legacy = agents.get(1)!;

      expect(upgraded.sqlite.prepare('SELECT * FROM agents').all()).toEqual(
        originalAgents.map((agent) => ({ ...agent, deleted_at: null })),
      );
      expect(upgraded.sqlite.prepare('SELECT * FROM remote_sessions').all()).toEqual(
        originalSessions,
      );
      expect(upgraded.sqlite.prepare('SELECT * FROM session_turns').all()).toEqual(originalTurns);
      expect(agents.list(false)).toEqual([]);
      expect(agents.list(true)).toHaveLength(1);
      expect(upgraded.sqlite.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(6);
      expect(upgraded.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      const fields = {
        name: legacy.name,
        instructions: legacy.instructions,
        avatar_ref: legacy.avatar_ref,
        bot_group_id: legacy.bot_group_id,
        is_main: legacy.is_main,
        model: legacy.model,
        thinking_level: legacy.thinking_level,
      };

      expect(() => agents.create(fields)).toThrow();
      createAgentDeletionRepository(upgraded).tombstone(legacy.id);
      agents.create(fields);
      expect(upgraded.sqlite.prepare('SELECT deleted_at FROM agents WHERE id = 1').get()).toEqual({
        deleted_at: expect.any(String),
      });
    } finally {
      upgraded.close();
    }

    const reopened = openDatabase(path);

    try {
      expect(reopened.sqlite.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(6);
      expect(createAgentsRepository(reopened).get(1)).toBeNull();
      expect(createAgentsRepository(reopened).list(true)).toHaveLength(1);
      expect(
        reopened.sqlite.prepare("SELECT * FROM remote_sessions WHERE id = 'saved'").all(),
      ).toEqual(originalSessions);
      expect(reopened.sqlite.prepare('SELECT * FROM session_turns').all()).toEqual(originalTurns);
      expect(reopened.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      reopened.close();
    }
  } finally {
    if (previous.open) previous.close();
  }
});

test('deleted names are reusable, live names remain unique, and active-list queries use indexes', () => {
  const database = openDatabase(':memory:');

  try {
    const agents = createAgentsRepository(database);
    const fields = {
      name: 'Reusable',
      instructions: '',
      avatar_ref: null,
      bot_group_id: null,
      is_main: false,
      model: null,
      thinking_level: null,
    };
    const first = agents.create(fields);

    expect(() => agents.create(fields)).toThrow();
    createAgentDeletionRepository(database).tombstone(first.id);
    const next = agents.create(fields);

    expect(next.id).not.toBe(first.id);
    expect(agents.get(first.id)).toBeNull();
    expect(agents.list(true).map((agent) => agent.id)).toEqual([next.id]);
    expect(() => agents.update(first.id, fields)).toThrow();
    expect(() => agents.archive(first.id)).toThrow();
    for (const query of [
      'SELECT * FROM agents WHERE deleted_at IS NULL AND archived_at IS NULL ORDER BY name,id',
      "SELECT * FROM agents WHERE deleted_at IS NULL AND name = 'Reusable'",
      'SELECT * FROM agents WHERE deleted_at IS NULL ORDER BY name,id',
    ]) {
      const plan = database.sqlite
        .prepare<[], { detail: string }>(`EXPLAIN QUERY PLAN ${query}`)
        .all()
        .map((row) => row.detail)
        .join('\n');

      expect(plan).toContain('USING INDEX');
      expect(plan).not.toMatch(/SCAN agents(?:\n|$)/);
      expect(plan).not.toContain('USE TEMP B-TREE');
    }
    expect(database.sqlite.prepare('SELECT * FROM remote_sessions').all()).toHaveLength(2);
  } finally {
    database.close();
  }
});
