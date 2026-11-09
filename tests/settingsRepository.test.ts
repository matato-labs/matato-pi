import { join } from 'node:path';

import Database from 'better-sqlite3';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { expect, test } from 'vitest';

import { openDatabase } from '../src/storage/database.ts';
import { createSettingsRepository } from '../src/storage/settingsRepository.ts';
import { storageFixture, temporaryDirectory } from './storageFixtures.ts';

test('metadata upsert never writes values or retires pending legacy ciphertext', () => {
  const storage = storageFixture();
  const repository = createSettingsRepository(storage);
  const key = 'legacy\n🔐';
  const ciphertext = Buffer.from('synthetic-encrypted-envelope');
  const timestamp = '2020-01-01T00:00:00.000Z';

  storage.sqlite
    .prepare('INSERT INTO secrets VALUES (?, ?, ?, ?)')
    .run(key, ciphertext, timestamp, timestamp);
  repository.upsertSecret(key);
  repository.upsertSecret('new');

  expect(repository.listSecrets().map((row) => Object.keys(row).sort())).toEqual([
    ['key', 'updated_at'],
    ['key', 'updated_at'],
  ]);
  expect(storage.sqlite.prepare('SELECT ciphertext FROM secrets WHERE key = ?').get(key)).toEqual({
    ciphertext,
  });
  expect(storage.sqlite.prepare('SELECT inserted_at FROM secrets WHERE key = ?').get(key)).toEqual({
    inserted_at: timestamp,
  });
  expect(storage.sqlite.prepare('SELECT ciphertext FROM secrets WHERE key = ?').get('new')).toEqual(
    { ciphertext: null },
  );

  repository.deleteSecret(key);
  repository.deleteSecret(key);

  expect(repository.listSecrets().map((row) => row.key)).toEqual(['new']);
});

test('incremental nullable-ciphertext migration preserves all old bytes and timestamps', () => {
  const path = join(temporaryDirectory(), 'upgrade.sqlite3');
  const migrations = readMigrationFiles({ migrationsFolder: 'src/storage/migrations' });
  const previous = new Database(path);

  previous.exec(
    'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at NUMERIC)',
  );
  for (const migration of migrations.slice(0, -1)) {
    migration.sql.forEach((statement) => previous.exec(statement));
    previous
      .prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
      .run(migration.hash, migration.folderMillis);
  }
  const ciphertext = Buffer.from([0, 255, 42, 128]);
  const key = ' unchanged\n🔐e\u0301 ';
  const insertedAt = '2021-01-01T00:00:00.000Z';
  const updatedAt = '2022-01-01T00:00:00.000Z';

  previous
    .prepare('INSERT INTO secrets VALUES (?, ?, ?, ?)')
    .run(key, ciphertext, insertedAt, updatedAt);
  previous.close();

  const upgraded = openDatabase(path);

  try {
    const repository = createSettingsRepository(upgraded);

    expect(upgraded.sqlite.prepare('SELECT * FROM secrets').all()).toEqual([
      { key, ciphertext, inserted_at: insertedAt, updated_at: updatedAt },
    ]);
    repository.upsertSecret('native-only');
    expect(
      upgraded.sqlite.prepare('SELECT ciphertext FROM secrets WHERE key = ?').get('native-only'),
    ).toEqual({ ciphertext: null });
    expect(upgraded.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
  } finally {
    upgraded.close();
  }
});
