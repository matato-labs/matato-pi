import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { migrateDatabase } from '../scripts/migrateDatabase.js';
import { openDatabase, sqlTimestamp } from '../src/storage/database.js';
import { storageFixture, temporaryDirectory } from './storageFixtures.js';

const baseline = readFileSync(new URL('./storageSchema.sql', import.meta.url), 'utf8');
const normalize = (sql: string) => sql.replaceAll('"', '').replace(/\s+/g, '').toLowerCase();
const snapshot = (sqlite: Database.Database) =>
  sqlite
    .prepare<[], { name: string; sql: string }>(
      "SELECT name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT IN ('schema_migrations','sqlite_sequence') ORDER BY name",
    )
    .all()
    .map(({ name, sql }) => ({ name, sql: normalize(sql) }));

afterEach(() => vi.unstubAllEnvs());

test('fresh database matches the application schema, indexes and constraints', () => {
  const app = storageFixture();
  const reference = new Database(':memory:');
  try {
    reference.exec(baseline);
    expect(snapshot(app.sqlite)).toEqual(snapshot(reference));
    expect(app.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(app.sqlite.prepare('SELECT * FROM settings').all()).toEqual([]);
    expect(() =>
      app.sqlite.exec(
        'INSERT INTO settings (id,inserted_at,updated_at) VALUES (2,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)',
      ),
    ).toThrow(/settings_singleton/);
  } finally {
    reference.close();
  }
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

test('legacy automation schemas are rejected without importing or modifying data', () => {
  const path = join(temporaryDirectory(), 'legacy.sqlite3');
  const original = new Database(path);
  original.exec(
    "CREATE TABLE automations (use_skill INTEGER, user_prompt TEXT); INSERT INTO automations VALUES (1,'keep')",
  );
  original.close();
  expect(() => openDatabase(path)).toThrow(/Elixir database import is unsupported/);
  const unchanged = new Database(path);
  try {
    expect(unchanged.prepare('SELECT * FROM automations').all()).toEqual([{ use_skill: 1, user_prompt: 'keep' }]);
  } finally {
    unchanged.close();
  }
});

test('fails closed on schema drift and never replaces existing tables', () => {
  const path = join(temporaryDirectory(), 'drift.sqlite3');
  const altered = new Database(path);
  altered.exec(baseline);
  altered.exec('DROP INDEX session_turns_admitted');
  altered.close();
  expect(() => openDatabase(path)).toThrow(/indexes: session_turns/);
});

test('SQL timestamps preserve expected precision', () => {
  const date = new Date('2026-10-29T08:09:10.123Z');
  expect(sqlTimestamp(date)).toBe('2026-10-29 08:09:10.123000');
  expect(sqlTimestamp(date, false)).toBe('2026-10-29 08:09:10');
});
