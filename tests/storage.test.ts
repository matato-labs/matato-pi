import Database from 'better-sqlite3';
import { readMigrationFiles } from 'drizzle-orm/migrator';

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { openDatabase, sqlTimestamp } from '../src/storage/database.js';
import { storageFixture, temporaryDirectory } from './storageFixtures.js';

const migrationCount = readMigrationFiles({ migrationsFolder: 'src/storage/migrations' }).length;

const normalize = (sql: string) => sql.replaceAll('"', '').replace(/\s+/g, '').toLowerCase();
const snapshot = (sqlite: Database.Database) =>
  sqlite
    .prepare<[], { name: string; sql: string }>(
      "SELECT name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name != 'sqlite_sequence' ORDER BY name",
    )
    .all()
    .map(({ name, sql }) => ({ name, sql: normalize(sql) }));

test('fresh database matches the application schema, indexes and constraints', () => {
  const app = storageFixture();

  expect(
    app.sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name != 'sqlite_sequence' ORDER BY name",
      )
      .all(),
  ).toEqual(
    [
      '__drizzle_migrations',
      'agents',
      'automations',
      'bot_groups',
      'bot_messages',
      'channel_bindings',
      'channel_connections',
      'channel_deliveries',
      'channel_events',
      'configuration',
      'desktop_connections',
      'desktop_workspace',
      'group_jobs',
      'group_members',
      'group_messages',
      'group_requests',
      'groups',
      'remote_sessions',
      'secrets',
      'session_turns',
      'settings',
    ].map((name) => ({ name })),
  );
  expect(app.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(app.sqlite.prepare('SELECT * FROM settings').all()).toEqual([]);
  expect(() =>
    app.sqlite.exec(
      'INSERT INTO settings (id,inserted_at,updated_at) VALUES (2,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)',
    ),
  ).toThrow(/settings_singleton/);
});

test('migrate uses the default directory and preserves data on repeat runs', () => {
  const root = temporaryDirectory();
  const env = { ...process.env, HOME: root, USERPROFILE: root, NODE_ENV: '' };

  execFileSync('npm', ['run', 'db:migrate'], { env });

  const path = join(root, '.config', 'pi-bot-dev', 'pi-bot.sqlite3');
  const migrated = new Database(path, { readonly: true });

  try {
    expect(migrated.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(
      migrationCount,
    );
    expect(migrated.prepare('SELECT * FROM configuration').all()).toEqual([]);
  } finally {
    migrated.close();
  }

  const app = openDatabase(path);
  const expected = snapshot(app.sqlite);

  app.sqlite.exec(
    "INSERT INTO configuration VALUES ('keep','value',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
  );
  app.close();
  execFileSync('npm', ['run', 'db:migrate'], { env });

  const reopened = openDatabase(path);

  try {
    expect(snapshot(reopened.sqlite)).toEqual(expected);
    expect(
      reopened.sqlite.prepare('SELECT value FROM configuration WHERE key = ?').get('keep'),
    ).toEqual({
      value: 'value',
    });
  } finally {
    reopened.close();
  }
});

test('unset NODE_ENV migrates isolated storage while the production database stays locked and unchanged', () => {
  const home = temporaryDirectory();
  const productionDirectory = join(home, '.config', 'pi-bot');

  mkdirSync(productionDirectory, { recursive: true });

  const path = join(productionDirectory, 'pi-bot.sqlite3');
  const production = new Database(path);

  try {
    production.exec(
      "CREATE TABLE sentinel (value TEXT); INSERT INTO sentinel VALUES ('production data'); BEGIN EXCLUSIVE",
    );

    const before = readFileSync(path);
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };

    delete env.NODE_ENV;
    execFileSync('npm', ['run', 'db:migrate'], { env });

    expect(readFileSync(path)).toEqual(before);
    expect(production.prepare('SELECT value FROM sentinel').get()).toEqual({
      value: 'production data',
    });

    const isolated = new Database(join(home, '.config', 'pi-bot-dev', 'pi-bot.sqlite3'), {
      readonly: true,
    });

    try {
      expect(isolated.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(
        migrationCount,
      );
    } finally {
      isolated.close();
    }
  } finally {
    production.close();
  }
});

test('databases without migration history fail without replacing data or partially applying the migration', () => {
  const path = join(temporaryDirectory(), 'legacy.sqlite3');
  const original = new Database(path);

  original.exec(
    "CREATE TABLE configuration (value TEXT); INSERT INTO configuration VALUES ('keep')",
  );
  original.close();

  expect(() => openDatabase(path)).toThrow(/configuration/);

  const unchanged = new Database(path);

  try {
    expect(unchanged.prepare('SELECT * FROM configuration').all()).toEqual([{ value: 'keep' }]);
    expect(unchanged.prepare('SELECT * FROM __drizzle_migrations').all()).toEqual([]);
    expect(unchanged.prepare("SELECT name FROM sqlite_master WHERE name = 'agents'").all()).toEqual(
      [],
    );
  } finally {
    unchanged.close();
  }
});

test('startup records the initial migration once and does not synchronize schema drift', () => {
  const path = join(temporaryDirectory(), 'migrated.sqlite3');
  const app = openDatabase(path);
  const history = app.sqlite.prepare('SELECT * FROM __drizzle_migrations').all();

  expect(history).toHaveLength(migrationCount);

  app.sqlite.exec('DROP INDEX session_turns_admitted');
  app.close();

  const reopened = openDatabase(path);

  try {
    expect(reopened.sqlite.prepare('SELECT * FROM __drizzle_migrations').all()).toEqual(history);
    expect(
      reopened.sqlite
        .prepare("SELECT name FROM sqlite_master WHERE name = 'session_turns_admitted'")
        .all(),
    ).toEqual([]);
  } finally {
    reopened.close();
  }
});

test('stored timestamps use ISO UTC with millisecond precision', () => {
  const date = new Date('2026-10-29T08:09:10.123Z');

  expect(sqlTimestamp(date)).toBe('2026-10-29T08:09:10.123Z');
});
