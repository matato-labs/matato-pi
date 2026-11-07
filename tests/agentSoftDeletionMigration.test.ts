import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

import { createAgentsRepository } from '../src/storage/agentsRepository.js';
import { createAgentDeletionRepository } from '../src/storage/agentDeletionRepository.js';
import { openDatabase } from '../src/storage/database.js';
import { temporaryDirectory } from './storageFixtures.js';

test('0006 upgrades an applied 0005 database without changing agents, sessions or legacy journal', () => {
  const root = temporaryDirectory();
  const migrations = join(root, 'migrations');

  cpSync(resolve('src/storage/migrations'), migrations, { recursive: true });
  const journalPath = join(migrations, 'meta/_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: Array<{ idx: number }>;
  };

  journal.entries = journal.entries.filter((entry) => entry.idx < 6);
  writeFileSync(journalPath, JSON.stringify(journal));
  const path = join(root, 'previous.sqlite3');
  const previous = new Database(path);

  try {
    migrate(drizzle(previous), { migrationsFolder: migrations });
    previous.exec(
      "INSERT INTO agents (name,archived_at,inserted_at,updated_at) VALUES ('Legacy','2026-01-01','2026-01-01','2026-01-01')",
    );
    previous.exec("INSERT INTO agent_deletion_files VALUES ('original','staged',1,'general')");
  } finally {
    previous.close();
  }
  const upgraded = openDatabase(path);

  try {
    const agents = createAgentsRepository(upgraded);

    expect(agents.get(1)).toMatchObject({
      name: 'Legacy',
      deleted_at: null,
      archived_at: '2026-01-01',
    });
    expect(agents.list(false)).toEqual([]);
    expect(agents.list(true)).toHaveLength(1);
    expect(upgraded.sqlite.prepare('SELECT * FROM agent_deletion_files').all()).toEqual([
      { original: 'original', staged: 'staged', agent_id: 1, source: 'general' },
    ]);
    expect(upgraded.sqlite.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(7);
  } finally {
    upgraded.close();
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
