import { join } from 'node:path';

import Database from 'better-sqlite3';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { expect, test, vi } from 'vitest';

import { createSettingsService } from '../src/domain/settings/index.ts';
import { channelSecrets } from '../src/server/adapters.ts';
import { openDatabase } from '../src/storage/database.ts';
import { createNativeSecretStore } from '../src/storage/nativeSecrets.ts';
import { createSettingsRepository } from '../src/storage/settingsRepository.ts';
import { storageFixture, temporaryDirectory } from './storageFixtures.ts';
import { createSecretStoreFixture } from './secretStoreFixture.ts';

test('metadata upsert stores only names and timestamps and preserves insertion time', () => {
  const storage = storageFixture();
  const repository = createSettingsRepository(storage);
  const key = 'saved\n🔐';
  const timestamp = '2020-01-01T00:00:00.000Z';

  storage.sqlite
    .prepare('INSERT INTO secret_metadata VALUES (?, ?, ?)')
    .run(key, timestamp, timestamp);
  repository.upsertSecret(key);
  repository.upsertSecret('new');

  expect(repository.listSecrets()).toEqual([
    { key: 'new', updated_at: expect.any(String) },
    { key, updated_at: expect.any(String) },
  ]);
  expect(storage.sqlite.prepare('SELECT * FROM secret_metadata WHERE key = ?').get(key)).toEqual({
    key,
    inserted_at: timestamp,
    updated_at: expect.any(String),
  });
  expect(repository.listSecrets()[1]!.updated_at).not.toBe(timestamp);
  expect(storage.sqlite.prepare('PRAGMA table_info(secret_metadata)').all()).toEqual([
    expect.objectContaining({ name: 'key', pk: 1, notnull: 1 }),
    expect.objectContaining({ name: 'inserted_at', notnull: 1 }),
    expect.objectContaining({ name: 'updated_at', notnull: 1 }),
  ]);

  repository.deleteSecret(key);
  repository.deleteSecret(key);

  expect(repository.listSecrets().map((row) => row.key)).toEqual(['new']);
});

const names = [
  '\ud800',
  '\ud801',
  '\udc00',
  '\ufffd',
  '\ud800\udc00',
  'prefix\ud800',
  'prefix\ud801',
  'prefix\ufffd',
  'prefix',
  '\\ud800',
  '00d8',
  'é',
  'e\u0301',
  '\0\ud800',
  '\0\ufffd',
];

test('exact UTF-16 metadata identities survive updates, restart, channel reads and deletion', async () => {
  const path = join(temporaryDirectory(), 'exact.sqlite3');
  const secretStore = createSecretStoreFixture();
  const database = openDatabase(path);
  const timestamp = '2020-01-01T00:00:00.000Z';

  try {
    database.sqlite
      .prepare('INSERT INTO secret_metadata VALUES (?, ?, ?)')
      .run('existing', timestamp, timestamp);
    database.sqlite
      .prepare('INSERT INTO secret_metadata VALUES (?, ?, ?)')
      .run(Buffer.from(names[0]!, 'utf16le'), timestamp, timestamp);
    const service = createSettingsService({
      repository: createSettingsRepository(database),
      secretStore,
    });

    for (const [index, key] of names.entries())
      service.putSecret({ key, value: `synthetic-${index}` });
    service.putSecret({ key: names[0]!, value: 'synthetic-updated' });
    expect(
      service
        .listSecrets()
        .map((row) => row.key)
        .sort(),
    ).toEqual([...names, 'existing'].sort());
    expect(
      database.sqlite
        .prepare(
          'SELECT typeof(key) AS type, count(*) AS count FROM secret_metadata GROUP BY typeof(key)',
        )
        .all(),
    ).toEqual([
      { type: 'blob', count: names.filter((key) => /\p{Surrogate}/u.test(key)).length },
      { type: 'text', count: names.filter((key) => !/\p{Surrogate}/u.test(key)).length + 1 },
    ]);
  } finally {
    database.close();
  }

  const restarted = openDatabase(path);

  try {
    const service = createSettingsService({
      repository: createSettingsRepository(restarted),
      secretStore,
    });
    const metadata = service.listSecrets();

    expect(metadata.map((row) => row.key).sort()).toEqual([...names, 'existing'].sort());
    expect(metadata.every((row) => typeof row.updated_at === 'string')).toBe(true);
    expect(
      restarted.sqlite
        .prepare('SELECT inserted_at FROM secret_metadata WHERE key = ?')
        .get('existing'),
    ).toEqual({ inserted_at: timestamp });
    expect(
      restarted.sqlite
        .prepare('SELECT inserted_at FROM secret_metadata WHERE key = ?')
        .get(Buffer.from(names[0]!, 'utf16le')),
    ).toEqual({ inserted_at: timestamp });
    for (const [index, key] of names.entries()) {
      const value = index === 0 ? 'synthetic-updated' : `synthetic-${index}`;

      expect(service.fetchSecret(key)).toBe(value);
      expect(await channelSecrets(service).get(key)).toBe(value);
    }
    for (const { key } of metadata.filter((row) => row.key !== 'existing')) {
      service.deleteSecret(key);
      service.deleteSecret(key);
      expect(secretStore.get(key)).toBeNull();
      expect(() => service.fetchSecret(key)).toThrow();
      expect(await channelSecrets(service).get(key)).toBeNull();
      expect(
        service
          .listSecrets()
          .filter((row) => row.key !== 'existing')
          .every((row) => secretStore.get(row.key) !== null),
      ).toBe(true);
    }
    expect(service.listSecrets()).toEqual([{ key: 'existing', updated_at: timestamp }]);
  } finally {
    restarted.close();
  }
});

test('0006 replaces old secret rows with an empty metadata index once without native access', () => {
  const root = temporaryDirectory();
  const path = join(root, 'upgrade.sqlite3');
  const migrations = readMigrationFiles({ migrationsFolder: 'src/storage/migrations' });
  const previous = new Database(path);
  const nativeEntry = {
    getPassword: vi.fn(() => 'retained-native-value'),
    setPassword: vi.fn(),
    deleteCredential: vi.fn(),
  };
  const entryFactory = vi.fn(() => nativeEntry);
  const nativeStore = createNativeSecretStore({ dataDir: root, entryFactory });

  previous.exec('BEGIN');
  previous.exec(
    'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at NUMERIC)',
  );
  for (const migration of migrations.slice(0, 6)) {
    migration.sql.forEach((statement) => previous.exec(statement));
    previous
      .prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
      .run(migration.hash, migration.folderMillis);
  }
  const timestamp = '2021-01-01T00:00:00.000Z';
  const insert = previous.prepare('INSERT INTO secrets VALUES (?, ?, ?, ?)');

  insert.run('legacy\n🔐', Buffer.from([0, 255, 42, 128]), timestamp, timestamp);
  insert.run('native-only', Buffer.from([1, 2, 3]), timestamp, timestamp);
  previous
    .prepare('INSERT INTO configuration VALUES (?, ?, ?, ?)')
    .run('keep', 'application data', timestamp, timestamp);
  previous.exec('COMMIT');
  previous.close();

  const upgraded = openDatabase(path);

  try {
    const repository = createSettingsRepository(upgraded);

    expect(
      upgraded.sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'secrets'").all(),
    ).toEqual([]);
    expect(repository.listSecrets()).toEqual([]);
    expect(upgraded.sqlite.prepare('SELECT * FROM secret_metadata').all()).toEqual([]);
    expect(upgraded.sqlite.prepare('SELECT * FROM configuration').all()).toEqual([
      { key: 'keep', value: 'application data', inserted_at: timestamp, updated_at: timestamp },
    ]);
    expect(upgraded.sqlite.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(
      migrations.length,
    );
    expect(upgraded.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    repository.upsertSecret('new-metadata');
  } finally {
    upgraded.close();
  }

  const reopened = openDatabase(path);

  try {
    expect(createSettingsRepository(reopened).listSecrets()).toEqual([
      { key: 'new-metadata', updated_at: expect.any(String) },
    ]);
    expect(reopened.sqlite.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(
      migrations.length,
    );
    expect(entryFactory).not.toHaveBeenCalled();
    expect(nativeEntry.getPassword).not.toHaveBeenCalled();
    expect(nativeEntry.setPassword).not.toHaveBeenCalled();
    expect(nativeEntry.deleteCredential).not.toHaveBeenCalled();
    expect(nativeStore.get('native-only')).toBe('retained-native-value');
  } finally {
    reopened.close();
  }
});
