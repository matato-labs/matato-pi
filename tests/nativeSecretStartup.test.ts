import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import lockfile from 'proper-lockfile';
import { afterEach, expect, test, vi } from 'vitest';

import { startApplication, type ApplicationOptions } from '../src/server/bootstrap.ts';
import { openDatabase } from '../src/storage/database.ts';
import { createEncryption } from '../src/storage/encryption.ts';
import { secrets } from '../src/storage/schema.ts';

import { createSecretStoreFixture } from './secretStoreFixture.ts';

const cleanup: Array<() => Promise<void>> = [];
const originalKey = Buffer.alloc(32, 73).toString('base64');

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

  async function start(overrides: Partial<ApplicationOptions> = {}) {
    const application = await startApplication({ ...options, ...overrides });
    cleanup.push(application.close);
    return application;
  }

  function seed() {
    const database = openDatabase(join(directory, 'matato-pi.sqlite3'));
    try {
      database.db
        .insert(secrets)
        .values({
          key: 'channel token',
          ciphertext: Buffer.from(
            createEncryption(Buffer.from(originalKey, 'base64')).encrypt(
              'channel token',
              'synthetic\nchannel 🔐',
            ),
          ),
          inserted_at: 'original',
          updated_at: 'original',
        })
        .run();
      return database.db.select().from(secrets).all();
    } finally {
      database.close();
    }
  }

  return { directory, secretStore, start, seed };
}

test('desktop and headless restart use one store and never consult master keys after migration', async () => {
  const f = fixture();
  f.seed();
  vi.stubEnv('MATATO_PI_MIGRATE_SECRETS', '1');
  vi.stubEnv('MATATO_PI_SECRETS_KEY', undefined);
  const readLegacyDesktopKey = vi.fn(() => originalKey);
  const desktop = await f.start({ readLegacyDesktopKey });
  expect(desktop.services.settings.fetchSecret('channel token')).toBe('synthetic\nchannel 🔐');
  expect(readLegacyDesktopKey).toHaveBeenCalledOnce();
  expect(desktop.services.database.db.select().from(secrets).all()[0]?.ciphertext).toBeNull();
  await desktop.close();

  vi.stubEnv('MATATO_PI_MIGRATE_SECRETS', undefined);
  vi.stubEnv('MATATO_PI_SECRETS_KEY', 'invalid and ignored after migration');
  const headless = await f.start();
  expect(headless.services.settings.fetchSecret('channel token')).toBe('synthetic\nchannel 🔐');
  headless.services.settings.putSecret({ key: 'other exact name', value: 'native value' });
  await headless.close();
  const restartedDesktop = await f.start({ readLegacyDesktopKey });
  expect(restartedDesktop.services.settings.fetchSecret('other exact name')).toBe('native value');
  expect(readLegacyDesktopKey).toHaveBeenCalledOnce();
});

test('migration failure releases the data lock and preserves original rows for explicit retry', async () => {
  const f = fixture();
  const original = f.seed();
  vi.stubEnv('MATATO_PI_MIGRATE_SECRETS', undefined);
  await expect(f.start()).rejects.toThrow(/explicit migration/);
  expect(await lockfile.check(f.directory)).toBe(false);
  const database = openDatabase(join(f.directory, 'matato-pi.sqlite3'));
  expect(database.db.select().from(secrets).all()).toEqual(original);
  database.close();
  vi.stubEnv('MATATO_PI_MIGRATE_SECRETS', '1');
  vi.stubEnv('MATATO_PI_SECRETS_KEY', originalKey);
  const recovered = await f.start();
  expect(recovered.services.settings.fetchSecret('channel token')).toBe('synthetic\nchannel 🔐');
});

test('fresh startup never reads legacy key material even when migration flag is set', async () => {
  const f = fixture();
  vi.stubEnv('MATATO_PI_MIGRATE_SECRETS', '1');
  vi.stubEnv('MATATO_PI_SECRETS_KEY', 'invalid legacy key');
  const readLegacyDesktopKey = vi.fn(() => {
    throw new Error('Legacy storage must not be consulted');
  });
  const app = await f.start({ readLegacyDesktopKey });
  expect(readLegacyDesktopKey).not.toHaveBeenCalled();
  app.services.settings.putSecret({ key: 'fresh', value: 'synthetic native value' });
  expect(app.services.database.db.select().from(secrets).all()[0]?.ciphertext).toBeNull();
});
