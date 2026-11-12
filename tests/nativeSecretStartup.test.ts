import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { afterEach, expect, test, vi } from 'vitest';

import { startApplication, type ApplicationOptions } from '../src/server/bootstrap.ts';
import { secrets } from '../src/storage/schema.ts';

import { createSecretStoreFixture } from './secretStoreFixture.ts';

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const close of cleanup.splice(0).reverse()) await close();
});

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'nativeSecretStartup-'));
  cleanup.push(async () => rmSync(directory, { recursive: true, force: true }));
  const uiDirectory = join(directory, 'ui');
  mkdirSync(uiDirectory);
  writeFileSync(join(uiDirectory, 'index.html'), '<div>synthetic UI</div>');
  const secretStore = createSecretStoreFixture();
  const options: ApplicationOptions = {
    dataDirectory: directory,
    sessionDirectory: join(directory, 'sessions'),
    uiDirectory,
    port: 0,
    startWorkers: false,
    telemetryEndpoint: '',
    secretStore,
    pi: {
      start: () => {
        throw new Error('Synthetic test must not start Pi');
      },
      discoverModels: async () => [],
      close: async () => {},
    },
  };

  async function start() {
    const application = await startApplication(options);
    cleanup.push(application.close);
    return application;
  }

  return { directory, secretStore, start };
}

function seedLegacyDatabase(directory: string): void {
  const database = new Database(join(directory, 'matato-pi.sqlite3'));
  try {
    database.exec('BEGIN');
    database.exec(
      'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at NUMERIC)',
    );
    const migrations = readMigrationFiles({ migrationsFolder: 'src/storage/migrations' });
    // Seed the schema before 0006_resetSecretMetadata drops the secrets table.
    for (const migration of migrations.slice(0, 6)) {
      migration.sql.forEach((statement) => database.exec(statement));
      database
        .prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
        .run(migration.hash, migration.folderMillis);
    }
    database
      .prepare('INSERT INTO secrets VALUES (?, ?, ?, ?)')
      .run('old token', Buffer.from('synthetic discarded ciphertext'), 'original', 'original');
    database.exec("INSERT INTO configuration VALUES ('keep', 'retained', 'original', 'original')");
    database.exec('COMMIT');
  } finally {
    database.close();
  }
}

test('desktop and headless restarts use native values and ignore legacy key material', async () => {
  const f = fixture();
  vi.stubEnv('MATATO_PI_SECRETS_KEY', 'invalid and ignored');
  const keyPath = join(f.directory, 'desktop-vault-key.bin');
  writeFileSync(keyPath, 'synthetic inaccessible old material');
  const desktop = await f.start();
  desktop.services.settings.putSecret({ key: 'channel token', value: 'synthetic\nchannel 🔐' });
  expect(Object.keys(desktop.services.database.db.select().from(secrets).all()[0]!).sort()).toEqual(
    ['inserted_at', 'key', 'updated_at'],
  );
  await desktop.close();

  const headless = await f.start();
  expect(headless.services.settings.fetchSecret('channel token')).toBe('synthetic\nchannel 🔐');
  headless.services.settings.putSecret({ key: 'other exact name', value: 'native value' });
  await headless.close();
  const restartedDesktop = await f.start();
  expect(restartedDesktop.services.settings.fetchSecret('other exact name')).toBe('native value');
  expect(readFileSync(keyPath, 'utf8')).toBe('synthetic inaccessible old material');
});

test('startup drops legacy rows without keys or native access and preserves unrelated data', async () => {
  const f = fixture();
  seedLegacyDatabase(f.directory);
  f.secretStore.set('retained native', 'synthetic native value');
  const get = vi.spyOn(f.secretStore, 'get');
  const set = vi.spyOn(f.secretStore, 'set');
  const remove = vi.spyOn(f.secretStore, 'delete');
  vi.stubEnv('MATATO_PI_SECRETS_KEY', undefined);
  const app = await f.start();
  expect(get).not.toHaveBeenCalled();
  expect(set).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  expect(app.services.settings.listSecrets()).toEqual([]);
  expect(
    app.services.database.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE name = 'secrets'")
      .get(),
  ).toBeUndefined();
  expect(
    app.services.database.sqlite
      .prepare("SELECT value FROM configuration WHERE key = 'keep'")
      .get(),
  ).toEqual({ value: 'retained' });
  expect(f.secretStore.get('retained native')).toBe('synthetic native value');
});
