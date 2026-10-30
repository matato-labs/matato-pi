import Database from 'better-sqlite3';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { migrateDatabase } from '../scripts/migrateDatabase.js';
import { openDatabase, schemaSql, sqlTimestamp } from '../src/storage/database.js';
import { storageFixture, temporaryDirectory } from './storageFixtures.js';

const normalize = (sql: string) => sql.replaceAll('"', '').replace(/\s+/g, '').toLowerCase();
const snapshot = (sqlite: Database.Database) =>
  sqlite
    .prepare<[], { name: string; sql: string }>(
      "SELECT name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name != 'sqlite_sequence' ORDER BY name",
    )
    .all()
    .map(({ name, sql }) => ({ name, sql: normalize(sql) }));

afterEach(() => vi.unstubAllEnvs());

test('fresh database matches the application schema, indexes and constraints', () => {
  const app = storageFixture();
  expect(
    app.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name != 'sqlite_sequence' ORDER BY name")
      .all(),
  ).toEqual(
    [
      'agents',
      'automations',
      'bot_messages',
      'channel_bindings',
      'channel_connections',
      'channel_deliveries',
      'channel_events',
      'configuration',
      'remote_sessions',
      'secrets',
      'session_turns',
      'settings',
    ].map((name) => ({ name })),
  );
  expect(app.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(app.sqlite.prepare('SELECT * FROM settings').all()).toEqual([]);
  expect(() =>
    app.sqlite.exec('INSERT INTO settings (id,inserted_at,updated_at) VALUES (2,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)'),
  ).toThrow(/settings_singleton/);
});

test('migrate creates a database in the configured directory and preserves data on repeat runs', () => {
  const root = temporaryDirectory();
  vi.stubEnv('PI_BOT_CONFIG', join(root, 'data'));
  vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', join(root, 'sessions'));
  const path = migrateDatabase();
  expect(path).toBe(join(root, 'data', 'pi-bot.sqlite3'));
  const app = openDatabase(path);
  const expected = snapshot(app.sqlite);
  app.sqlite.exec("INSERT INTO configuration VALUES ('keep','value',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)");
  app.close();
  expect(migrateDatabase()).toBe(path);
  const reopened = openDatabase(path);
  try {
    expect(snapshot(reopened.sqlite)).toEqual(expected);
    expect(reopened.sqlite.prepare('SELECT value FROM configuration WHERE key = ?').get('keep')).toEqual({
      value: 'value',
    });
  } finally {
    reopened.close();
  }
});

test('unrecognized databases are rejected without modifying data', () => {
  const path = join(temporaryDirectory(), 'unrecognized.sqlite3');
  const original = new Database(path);
  original.exec("CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES ('keep')");
  original.close();
  expect(() => openDatabase(path)).toThrow(/Unsupported database tables/);
  const unchanged = new Database(path);
  try {
    expect(unchanged.prepare('SELECT * FROM notes').all()).toEqual([{ body: 'keep' }]);
  } finally {
    unchanged.close();
  }
});

test('fails closed on schema drift and never replaces existing tables', () => {
  const path = join(temporaryDirectory(), 'drift.sqlite3');
  const altered = new Database(path);
  altered.exec(schemaSql);
  altered.exec('DROP INDEX session_turns_admitted');
  altered.close();
  expect(() => openDatabase(path)).toThrow(/indexes: session_turns/);
});

test('stored timestamps use ISO UTC with millisecond precision', () => {
  const date = new Date('2026-10-29T08:09:10.123Z');
  expect(sqlTimestamp(date)).toBe('2026-10-29T08:09:10.123Z');
});
