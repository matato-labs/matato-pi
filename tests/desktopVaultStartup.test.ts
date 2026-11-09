import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import lockfile from 'proper-lockfile';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';

import { desktopVaultKey, VaultKeyError } from '../src/desktop/vaultKey.ts';
import type { PiPort } from '../src/domain/sessions/types.ts';
import { startApplication, type ApplicationOptions } from '../src/server/bootstrap.ts';
import { secrets } from '../src/storage/schema.ts';
import {
  otherSyntheticKey,
  syntheticKey,
  syntheticStorage,
  vaultDirectory,
} from './desktopVaultFixture.ts';

afterEach(() => vi.unstubAllEnvs());

function fixture() {
  vi.stubEnv('MATATO_PI_SECRETS_KEY', undefined);
  const root = vaultDirectory();
  const dataDirectory = join(root, 'data');
  const uiDirectory = join(root, 'ui');
  mkdirSync(uiDirectory);
  writeFileSync(join(uiDirectory, 'index.html'), '<div>Synthetic vault test</div>');
  const pi: PiPort = {
    close: vi.fn(async () => {}),
    discoverModels: vi.fn(async () => []),
    start: vi.fn(() => {
      throw new Error('Workers must not start in vault tests');
    }),
  };
  const options: ApplicationOptions = {
    dataDirectory,
    sessionDirectory: join(root, 'sessions'),
    uiDirectory,
    port: 0,
    startWorkers: false,
    telemetryEndpoint: '',
    pi,
  };
  const storage = syntheticStorage();
  const running: Array<Awaited<ReturnType<typeof startApplication>>> = [];
  onTestFinished(async () => {
    for (const app of running.reverse()) await app.close();
  });

  return {
    options,
    storage,
    pi,
    path: join(dataDirectory, 'desktop-vault-key.bin'),
    async start(overrides: ApplicationOptions = {}) {
      const app = await startApplication({ ...options, ...overrides });
      running.push(app);
      return app;
    },
    async seed() {
      const app = await this.start({ encryptionKey: syntheticKey });
      app.services.settings.putSecret({ key: 'first', value: 'synthetic-first-value' });
      app.services.settings.putSecret({ key: 'second', value: 'synthetic-second-value' });
      const rows = secretRows(app);
      await app.close();
      return rows;
    },
  };
}

function secretRows(app: Awaited<ReturnType<typeof startApplication>>) {
  return app.services.database.db.select().from(secrets).orderBy(secrets.key).all();
}

test('adopts the original environment key for a seeded headless database and recovers secrets without env on restart', async () => {
  const f = fixture();
  const originalRows = await f.seed();
  expect(existsSync(f.path)).toBe(false);
  vi.stubEnv('MATATO_PI_SECRETS_KEY', syntheticKey);

  const desktop = await f.start({ resolveEncryptionKey: desktopVaultKey(f.storage) });
  expect(desktop.services.settings.fetchSecret('first')).toBe('synthetic-first-value');
  expect(secretRows(desktop)).toEqual(originalRows);
  const material = readFileSync(f.path);
  expect(f.storage.decryptString(material)).toBe(syntheticKey);
  expect(material.includes(Buffer.from(syntheticKey))).toBe(false);
  await desktop.close();

  vi.stubEnv('MATATO_PI_SECRETS_KEY', undefined);
  const nextStorage = syntheticStorage();
  const restarted = await f.start({ resolveEncryptionKey: desktopVaultKey(nextStorage) });
  expect(restarted.services.settings.fetchSecret('first')).toBe('synthetic-first-value');
  expect(restarted.services.settings.fetchSecret('second')).toBe('synthetic-second-value');
  expect(secretRows(restarted)).toEqual(originalRows);
  expect(readFileSync(f.path)).toEqual(material);
  expect(nextStorage.encryptString).not.toHaveBeenCalled();
  expect(f.pi.start).not.toHaveBeenCalled();
});

test.each([
  'missing original key',
  'wrong environment key',
  'empty environment key',
  'unavailable OS storage',
])('startup with %s releases the lock and preserves all secret ciphertext', async (scenario) => {
  const f = fixture();
  const originalRows = await f.seed();
  if (scenario === 'wrong environment key') vi.stubEnv('MATATO_PI_SECRETS_KEY', otherSyntheticKey);
  if (scenario === 'empty environment key') vi.stubEnv('MATATO_PI_SECRETS_KEY', '');
  if (scenario === 'unavailable OS storage') f.storage.isEncryptionAvailable.mockReturnValue(false);

  await expect(f.start({ resolveEncryptionKey: desktopVaultKey(f.storage) })).rejects.toThrow(
    VaultKeyError,
  );
  expect(await lockfile.check(f.options.dataDirectory!)).toBe(false);
  expect(existsSync(f.path)).toBe(false);
  expect(f.storage.encryptString).not.toHaveBeenCalled();
  expect(f.pi.start).not.toHaveBeenCalled();

  vi.stubEnv('MATATO_PI_SECRETS_KEY', undefined);
  const recovered = await f.start({ encryptionKey: syntheticKey });
  expect(secretRows(recovered)).toEqual(originalRows);
  expect(recovered.services.settings.fetchSecret('first')).toBe('synthetic-first-value');
});

test('OS encryption failure releases the lock and permits adoption on retry without changing rows', async () => {
  const f = fixture();
  const originalRows = await f.seed();
  vi.stubEnv('MATATO_PI_SECRETS_KEY', syntheticKey);
  f.storage.encryptString.mockImplementationOnce(() => {
    throw new Error('Synthetic OS encryption failure');
  });

  await expect(f.start({ resolveEncryptionKey: desktopVaultKey(f.storage) })).rejects.toThrow(
    VaultKeyError,
  );
  expect(await lockfile.check(f.options.dataDirectory!)).toBe(false);
  expect(existsSync(f.path)).toBe(false);

  const recovered = await f.start({ resolveEncryptionKey: desktopVaultKey(f.storage) });
  expect(secretRows(recovered)).toEqual(originalRows);
  expect(recovered.services.settings.fetchSecret('first')).toBe('synthetic-first-value');
  expect(f.storage.decryptString(readFileSync(f.path))).toBe(syntheticKey);
});

test('mixed-key rows prevent adoption before key persistence and preserve both rows', async () => {
  const f = fixture();
  await f.seed();
  const secondWriter = await f.start({ encryptionKey: otherSyntheticKey });
  secondWriter.services.settings.putSecret({ key: 'second', value: 'synthetic-other-key-value' });
  const mixedRows = secretRows(secondWriter);
  await secondWriter.close();
  vi.stubEnv('MATATO_PI_SECRETS_KEY', syntheticKey);

  await expect(f.start({ resolveEncryptionKey: desktopVaultKey(f.storage) })).rejects.toThrow(
    /cannot unlock all/,
  );
  expect(await lockfile.check(f.options.dataDirectory!)).toBe(false);
  expect(existsSync(f.path)).toBe(false);
  expect(f.storage.encryptString).not.toHaveBeenCalled();

  const recovered = await f.start({ encryptionKey: otherSyntheticKey });
  expect(secretRows(recovered)).toEqual(mixedRows);
  expect(recovered.services.settings.fetchSecret('second')).toBe('synthetic-other-key-value');
});

test.each(['conflicting environment key', 'corrupt OS material', 'locked OS keyring'])(
  '%s fails without replacing stored material and allows the next owner',
  async (scenario) => {
    const f = fixture();
    const originalRows = await f.seed();
    const adopted = await f.start({
      encryptionKey: syntheticKey,
      resolveEncryptionKey: desktopVaultKey(f.storage),
    });
    await adopted.close();
    if (scenario === 'conflicting environment key')
      vi.stubEnv('MATATO_PI_SECRETS_KEY', otherSyntheticKey);
    if (scenario === 'corrupt OS material') writeFileSync(f.path, 'synthetic-corrupt-material');
    if (scenario === 'locked OS keyring')
      f.storage.decryptString.mockImplementation(() => {
        throw new Error('Synthetic locked keyring');
      });
    const material = readFileSync(f.path);
    f.storage.encryptString.mockClear();

    await expect(f.start({ resolveEncryptionKey: desktopVaultKey(f.storage) })).rejects.toThrow(
      VaultKeyError,
    );
    expect(await lockfile.check(f.options.dataDirectory!)).toBe(false);
    expect(readFileSync(f.path)).toEqual(material);
    expect(f.storage.encryptString).not.toHaveBeenCalled();

    const recovered = await f.start({ encryptionKey: syntheticKey });
    expect(secretRows(recovered)).toEqual(originalRows);
    expect(recovered.services.settings.fetchSecret('first')).toBe('synthetic-first-value');
    expect(readFileSync(f.path)).toEqual(material);
  },
);

test('failure after vault resolution releases ownership but keeps the newly adopted key and ciphertext', async () => {
  const f = fixture();
  const originalRows = await f.seed();
  vi.stubEnv('MATATO_PI_SECRETS_KEY', syntheticKey);

  await expect(
    f.start({
      resolveEncryptionKey: desktopVaultKey(f.storage),
      uiDirectory: join(f.options.uiDirectory!, 'missing-ui'),
    }),
  ).rejects.toThrow(/UI build missing/);
  expect(await lockfile.check(f.options.dataDirectory!)).toBe(false);
  const material = readFileSync(f.path);
  expect(f.storage.decryptString(material)).toBe(syntheticKey);
  expect(f.pi.close).toHaveBeenCalled();

  vi.stubEnv('MATATO_PI_SECRETS_KEY', undefined);
  const recovered = await f.start({ resolveEncryptionKey: desktopVaultKey(syntheticStorage()) });
  expect(secretRows(recovered)).toEqual(originalRows);
  expect(recovered.services.settings.fetchSecret('second')).toBe('synthetic-second-value');
  expect(readFileSync(f.path)).toEqual(material);
});

test('headless remains environment-based and does not consult an existing desktop key file', async () => {
  const f = fixture();
  const originalRows = await f.seed();
  const desktop = await f.start({
    encryptionKey: syntheticKey,
    resolveEncryptionKey: desktopVaultKey(f.storage),
  });
  await desktop.close();
  const material = readFileSync(f.path);
  f.storage.decryptString.mockClear();

  const noEnv = await f.start();
  expect(noEnv.services.settings.secretsConfigured()).toBe(false);
  expect(() => noEnv.services.settings.fetchSecret('first')).toThrow(/unavailable/);
  expect(() => noEnv.services.settings.putSecret({ key: 'new', value: 'synthetic' })).toThrow(
    /not_configured/,
  );
  await noEnv.close();

  vi.stubEnv('MATATO_PI_SECRETS_KEY', syntheticKey);
  const headless = await f.start();
  expect(headless.services.settings.secretsConfigured()).toBe(true);
  expect(headless.services.settings.fetchSecret('first')).toBe('synthetic-first-value');
  expect(secretRows(headless)).toEqual(originalRows);
  expect(readFileSync(f.path)).toEqual(material);
  expect(f.storage.decryptString).not.toHaveBeenCalled();
});
