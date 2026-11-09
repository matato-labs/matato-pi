import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import { openDatabase } from '../src/storage/database.ts';
import { createEncryption } from '../src/storage/encryption.ts';
import { migrateSecrets, SecretMigrationError } from '../src/storage/secretMigration.ts';
import { secrets } from '../src/storage/schema.ts';

import { createSecretStoreFixture } from './secretStoreFixture.ts';

const cleanup: Array<() => void> = [];
const key = Buffer.alloc(32, 73).toString('base64');
const names = [' Exact / 密钥 🔐 ', 'second'];
const values = [' first\nline\r\n密钥 🔐 ', 'second synthetic value'];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const close of cleanup.splice(0).reverse()) close();
});

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'secretMigration-'));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const database = openDatabase(join(directory, 'test.sqlite3'));
  cleanup.push(() => database.close());
  const encryption = createEncryption(Buffer.from(key, 'base64'));
  for (const [index, name] of names.entries())
    database.db
      .insert(secrets)
      .values({
        key: name,
        ciphertext: Buffer.from(encryption.encrypt(name, values[index]!)),
        inserted_at: 'original-inserted',
        updated_at: 'original-updated',
      })
      .run();
  const original = database.db.select().from(secrets).all();
  const store = createSecretStoreFixture();
  const options = { enabled: true, dataDirectory: directory };
  vi.stubEnv('MATATO_PI_SECRETS_KEY', key);

  return { database, store, options, original };
}

test('explicit migration copies exact values, retires only ciphertext, and retries without a key', () => {
  const f = fixture();
  migrateSecrets(f.database, f.store, f.options);
  expect(names.map(f.store.get)).toEqual(values);
  expect(f.database.db.select().from(secrets).all()).toEqual(
    f.original.map((row) => ({ ...row, ciphertext: null })),
  );
  vi.stubEnv('MATATO_PI_SECRETS_KEY', undefined);
  const readDesktopKey = vi.fn();
  migrateSecrets(f.database, f.store, { ...f.options, readDesktopKey });
  expect(readDesktopKey).not.toHaveBeenCalled();
  expect(names.map(f.store.get)).toEqual(values);
});

test('opt-in is required before reading any legacy key or native credential', () => {
  const f = fixture();
  const readDesktopKey = vi.fn();
  const get = vi.spyOn(f.store, 'get');
  expect(() =>
    migrateSecrets(f.database, f.store, { ...f.options, enabled: false, readDesktopKey }),
  ).toThrow(/MATATO_PI_MIGRATE_SECRETS=1/);
  expect(readDesktopKey).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
  expect(f.database.db.select().from(secrets).all()).toEqual(f.original);
});

test.each([undefined, 'invalid', Buffer.alloc(32, 12).toString('base64')])(
  'missing, malformed, and wrong keys preserve every source row (case %#)',
  (environmentKey) => {
    const f = fixture();
    vi.stubEnv('MATATO_PI_SECRETS_KEY', environmentKey);
    const set = vi.spyOn(f.store, 'set');
    expect(() => migrateSecrets(f.database, f.store, f.options)).toThrow(SecretMigrationError);
    expect(set).not.toHaveBeenCalled();
    expect(f.database.db.select().from(secrets).all()).toEqual(f.original);
  },
);

test('authenticates every legacy row before writing any native value', () => {
  const f = fixture();
  f.database.sqlite
    .prepare('UPDATE secrets SET ciphertext = ? WHERE key = ?')
    .run(Buffer.from('corrupt synthetic ciphertext'), names[1]);
  const before = f.database.db.select().from(secrets).all();
  const set = vi.spyOn(f.store, 'set');
  expect(() => migrateSecrets(f.database, f.store, f.options)).toThrow(SecretMigrationError);
  expect(set).not.toHaveBeenCalled();
  expect(f.database.db.select().from(secrets).all()).toEqual(before);
});

test('preflights all conflicts without overwriting or copying earlier rows', () => {
  const f = fixture();
  f.store.set(names[1]!, 'different synthetic native value');
  const set = vi.spyOn(f.store, 'set');
  expect(() => migrateSecrets(f.database, f.store, f.options)).toThrow(/conflicting native/);
  expect(set).not.toHaveBeenCalled();
  expect(f.store.get(names[0]!)).toBeNull();
  expect(f.store.get(names[1]!)).toBe('different synthetic native value');
  expect(f.database.db.select().from(secrets).all()).toEqual(f.original);
});

test('partial native failure keeps all ciphertext and retry reuses verified values', () => {
  const f = fixture();
  const set = f.store.set;
  const writes = vi.spyOn(f.store, 'set').mockImplementation((name, value) => {
    if (name === names[1]) throw new Error('synthetic locked credential service');
    set(name, value);
  });
  expect(() => migrateSecrets(f.database, f.store, f.options)).toThrow(/safe to retry/);
  expect(f.store.get(names[0]!)).toBe(values[0]);
  expect(f.database.db.select().from(secrets).all()).toEqual(f.original);
  writes.mockImplementation(set).mockClear();
  migrateSecrets(f.database, f.store, f.options);
  expect(writes).toHaveBeenCalledExactlyOnceWith(names[1], values[1]);
  expect(
    f.database.db
      .select()
      .from(secrets)
      .all()
      .every((row) => row.ciphertext === null),
  ).toBe(true);
});

test('failed read-back and finalization keep legacy ciphertext recoverable', () => {
  const f = fixture();
  const set = vi.spyOn(f.store, 'set').mockImplementation(() => {});
  expect(() => migrateSecrets(f.database, f.store, f.options)).toThrow(/migration failed/i);
  expect(f.database.db.select().from(secrets).all()).toEqual(f.original);
  set.mockRestore();
  f.database.sqlite.exec(
    "CREATE TRIGGER fail_retirement BEFORE UPDATE OF ciphertext ON secrets BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END",
  );
  expect(() => migrateSecrets(f.database, f.store, f.options)).toThrow(/migration failed/i);
  expect(names.map(f.store.get)).toEqual(values);
  expect(f.database.db.select().from(secrets).all()).toEqual(f.original);
  f.database.sqlite.exec('DROP TRIGGER fail_retirement');
  migrateSecrets(f.database, f.store, f.options);
  expect(
    f.database.db
      .select()
      .from(secrets)
      .all()
      .every((row) => row.ciphertext === null),
  ).toBe(true);
});

test('a source change during copying prevents ciphertext retirement', () => {
  const f = fixture();
  const set = f.store.set;
  vi.spyOn(f.store, 'set').mockImplementation((name, value) => {
    set(name, value);
    if (name === names[1])
      f.database.sqlite
        .prepare('UPDATE secrets SET ciphertext = ? WHERE key = ?')
        .run(Buffer.from('externally changed synthetic ciphertext'), names[0]);
  });
  expect(() => migrateSecrets(f.database, f.store, f.options)).toThrow(/migration failed/i);
  expect(
    f.database.db
      .select()
      .from(secrets)
      .all()
      .every((row) => row.ciphertext !== null),
  ).toBe(true);
  expect(names.map(f.store.get)).toEqual(values);
});

test('final verification catches a previously copied native value becoming inaccessible', () => {
  const f = fixture();
  const set = f.store.set;
  vi.spyOn(f.store, 'set').mockImplementation((name, value) => {
    set(name, value);
    if (name === names[1]) f.store.delete(names[0]!);
  });
  expect(() => migrateSecrets(f.database, f.store, f.options)).toThrow(/migration failed/i);
  expect(f.database.db.select().from(secrets).all()).toEqual(f.original);
});

test('desktop key recovery works only for migration and rejects conflicting environment keys', () => {
  const f = fixture();
  const readDesktopKey = vi.fn(() => key);
  vi.stubEnv('MATATO_PI_SECRETS_KEY', Buffer.alloc(32, 19).toString('base64'));
  expect(() => migrateSecrets(f.database, f.store, { ...f.options, readDesktopKey })).toThrow(
    /conflicts with desktop-vault-key.bin/,
  );
  expect(f.database.db.select().from(secrets).all()).toEqual(f.original);
  vi.stubEnv('MATATO_PI_SECRETS_KEY', undefined);
  migrateSecrets(f.database, f.store, { ...f.options, readDesktopKey });
  expect(names.map(f.store.get)).toEqual(values);
});
