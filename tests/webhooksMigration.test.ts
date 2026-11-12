import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

import { openDatabase } from '../src/storage/database.ts';
import { createWebhooksRepository } from '../src/storage/webhooksRepository.ts';
import { temporaryDirectory } from './storageFixtures.ts';

test.each([6, 7])(
  '0008 adds webhook storage to a populated 000%i database without changing standing conversations',
  (version) => {
    const root = temporaryDirectory();
    const migrations = join(root, 'migrations');
    cpSync(resolve('src/storage/migrations'), migrations, { recursive: true });
    const journalPath = join(migrations, 'meta/_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: Array<{ idx: number }>;
    };
    journal.entries = journal.entries.filter((entry) => entry.idx <= version);
    writeFileSync(journalPath, JSON.stringify(journal));
    const path = join(root, 'previous.sqlite3');
    const previous = new Database(path);
    let original: Array<object>;
    try {
      migrate(drizzle(previous), { migrationsFolder: migrations });
      previous.exec(
        "INSERT INTO agents (name,instructions,inserted_at,updated_at) VALUES ('Legacy','Keep instructions','2026-01-01','2026-01-01')",
      );
      previous.exec(
        "INSERT INTO remote_sessions (id,name,agent_id,status,inserted_at,updated_at) VALUES ('standing','Keep conversation',1,'idle','2026-01-01','2026-01-01')",
      );
      original = previous.prepare<[], object>('SELECT * FROM remote_sessions').all();
    } finally {
      previous.close();
    }
    const upgraded = openDatabase(path);
    try {
      expect(upgraded.sqlite.prepare('SELECT * FROM remote_sessions').all()).toEqual(original);
      const repository = createWebhooksRepository(upgraded);
      const webhook = repository.create({
        id: 'retained',
        agent_id: 1,
        name: 'Events',
        instructions: 'Review events',
        enabled: true,
        token_hash: 'hash-only',
      });
      expect(webhook.session_id).toBe('standing');
      expect(upgraded.sqlite.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(9);
      expect(upgraded.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      upgraded.close();
    }
    const reopened = openDatabase(path);
    try {
      expect(createWebhooksRepository(reopened).get('retained')).toMatchObject({
        token_hash: 'hash-only',
        session_id: 'standing',
        instructions: 'Review events',
      });
      expect(reopened.sqlite.prepare('SELECT * FROM remote_sessions').all()).toEqual(original);
    } finally {
      reopened.close();
    }
  },
);
