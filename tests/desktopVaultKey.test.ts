import { execFileSync } from 'node:child_process';
import type * as FileSystem from 'node:fs';
import {
  chmodSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import { desktopVaultKey, VaultKeyError } from '../src/desktop/vaultKey.ts';
import { createEncryption, decodeEncryptionKey } from '../src/storage/encryption.ts';
import {
  otherSyntheticKey,
  syntheticKey,
  syntheticStorage,
  vaultDirectory,
} from './desktopVaultFixture.ts';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof FileSystem>();
  return { ...fs, writeFileSync: vi.fn(fs.writeFileSync), fsyncSync: vi.fn(fs.fsyncSync) };
});

afterEach(() => vi.clearAllMocks());

function fixture() {
  const dataDirectory = vaultDirectory();
  const storage = syntheticStorage();
  const input: Parameters<ReturnType<typeof desktopVaultKey>>[0] = {
    dataDirectory,
    existingKey: undefined,
    secrets: [],
  };
  return {
    input,
    storage,
    path: join(dataDirectory, 'desktop-vault-key.bin'),
    resolve: desktopVaultKey(storage),
  };
}

function secret(key = syntheticKey, name = 'fixture-secret') {
  return {
    key: name,
    ciphertext: createEncryption(decodeEncryptionKey(key)).encrypt(name, 'synthetic-value'),
  };
}

test('generates, privately persists, and reuses an OS-encrypted key without rewriting', () => {
  const f = fixture();
  const key = f.resolve(f.input);
  const encrypted = readFileSync(f.path);

  expect(decodeEncryptionKey(key)).toHaveLength(32);
  expect(encrypted.includes(Buffer.from(key))).toBe(false);
  expect(f.storage.decryptString(encrypted)).toBe(key);
  if (process.platform !== 'win32') expect(statSync(f.path).mode & 0o777).toBe(0o600);
  expect(readdirSync(f.input.dataDirectory)).toEqual(['desktop-vault-key.bin']);

  const before = statSync(f.path);
  const restartedStorage = syntheticStorage();
  expect(desktopVaultKey(restartedStorage)(f.input)).toBe(key);
  expect(restartedStorage.encryptString).not.toHaveBeenCalled();
  expect(readFileSync(f.path)).toEqual(encrypted);
  expect(statSync(f.path).mtimeMs).toBe(before.mtimeMs);
});

test('adopts an environment key only after authenticating existing rows; matching overrides reuse it', () => {
  const f = fixture();
  f.input.existingKey = syntheticKey;
  f.input.secrets = [secret(), secret(syntheticKey, 'second-secret')];

  expect(f.resolve(f.input)).toBe(syntheticKey);
  const encrypted = readFileSync(f.path);
  expect(f.storage.decryptString(encrypted)).toBe(syntheticKey);
  expect(f.resolve(f.input)).toBe(syntheticKey);
  expect(f.storage.encryptString).toHaveBeenCalledTimes(1);
  expect(readFileSync(f.path)).toEqual(encrypted);
});

test('rejects a conflicting override without changing the stored key', () => {
  const f = fixture();
  f.resolve({ ...f.input, existingKey: syntheticKey });
  const encrypted = readFileSync(f.path);

  expect(() => f.resolve({ ...f.input, existingKey: otherSyntheticKey })).toThrow(/conflicts/);
  expect(readFileSync(f.path)).toEqual(encrypted);
  expect(f.storage.encryptString).toHaveBeenCalledTimes(1);
  expect(f.resolve(f.input)).toBe(syntheticKey);
});

test('requires the original key for existing rows and never generates replacement material', () => {
  const f = fixture();
  expect(() => f.resolve({ ...f.input, secrets: [secret()] })).toThrow(/original key/);
  expect(f.storage.encryptString).not.toHaveBeenCalled();
  expect(readdirSync(f.input.dataDirectory)).toEqual([]);
});

test.each(['wrong key', 'mixed rows', 'wrong secret name'])(
  '%s prevents persistence',
  (scenario) => {
    const f = fixture();
    const rows =
      scenario === 'mixed rows'
        ? [secret(), secret(otherSyntheticKey, 'second-secret')]
        : [secret()];
    if (scenario === 'wrong secret name') rows[0]!.key = 'renamed-secret';
    const existingKey = scenario === 'wrong key' ? otherSyntheticKey : syntheticKey;

    expect(() => f.resolve({ ...f.input, existingKey, secrets: rows })).toThrow(
      /cannot unlock all/,
    );
    expect(f.storage.encryptString).not.toHaveBeenCalled();
    expect(readdirSync(f.input.dataDirectory)).toEqual([]);
  },
);

test('a stored key that cannot unlock rows is preserved, not replaced', () => {
  const f = fixture();
  f.resolve({ ...f.input, existingKey: otherSyntheticKey });
  const encrypted = readFileSync(f.path);

  expect(() => f.resolve({ ...f.input, secrets: [secret()] })).toThrow(/cannot unlock all/);
  expect(readFileSync(f.path)).toEqual(encrypted);
  expect(f.storage.encryptString).toHaveBeenCalledTimes(1);
});

test.each([
  '',
  'not-base64',
  Buffer.alloc(31).toString('base64'),
  `${syntheticKey}\n`,
  `${'A'.repeat(42)}B=`,
])('rejects invalid environment key %j even when a valid stored key exists', (existingKey) => {
  const f = fixture();
  expect(() => f.resolve({ ...f.input, existingKey })).toThrow(/base64-encoded 32-byte/);
  expect(existsSync(f.path)).toBe(false);
  f.resolve({ ...f.input, existingKey: syntheticKey });
  const encrypted = readFileSync(f.path);
  expect(() => f.resolve({ ...f.input, existingKey })).toThrow(/base64-encoded 32-byte/);
  expect(readFileSync(f.path)).toEqual(encrypted);
});

test.each(
  process.platform === 'linux' ? ['unavailable', 'basic_text', 'unknown'] : ['unavailable'],
)('refuses %s storage before reading or writing keys', (backend) => {
  const f = fixture();
  f.resolve({ ...f.input, existingKey: syntheticKey });
  const encrypted = readFileSync(f.path);
  f.storage.encryptString.mockClear();
  f.storage.decryptString.mockClear();
  if (backend === 'unavailable') f.storage.isEncryptionAvailable.mockReturnValue(false);
  else f.storage.getSelectedStorageBackend.mockReturnValue(backend);

  expect(() => f.resolve(f.input)).toThrow(/OS secure storage is unavailable/);
  expect(f.storage.decryptString).not.toHaveBeenCalled();
  expect(f.storage.encryptString).not.toHaveBeenCalled();
  expect(readFileSync(f.path)).toEqual(encrypted);
});

test.each(['corrupt ciphertext', 'invalid decrypted key', 'locked keyring'])(
  'preserves stored material on %s, even with a valid override',
  (scenario) => {
    const f = fixture();
    const encrypted =
      scenario === 'corrupt ciphertext'
        ? Buffer.from('synthetic-corrupt-material')
        : f.storage.encryptString(scenario === 'invalid decrypted key' ? '' : syntheticKey);
    writeFileSync(f.path, encrypted, { mode: 0o600 });
    f.storage.encryptString.mockClear();
    if (scenario === 'locked keyring')
      f.storage.decryptString.mockImplementation(() => {
        throw new Error('Synthetic locked keyring');
      });

    expect(() => f.resolve({ ...f.input, existingKey: syntheticKey })).toThrow(VaultKeyError);
    expect(() => f.resolve(f.input)).toThrow(VaultKeyError);
    expect(readFileSync(f.path)).toEqual(encrypted);
    expect(f.storage.encryptString).not.toHaveBeenCalled();
  },
);

test.skipIf(process.platform === 'win32')(
  'rejects public key-file permissions without repairing or replacing them',
  () => {
    const f = fixture();
    f.resolve({ ...f.input, existingKey: syntheticKey });
    const encrypted = readFileSync(f.path);
    chmodSync(f.path, 0o644);

    expect(() => f.resolve(f.input)).toThrow(/private permissions/);
    expect(statSync(f.path).mode & 0o777).toBe(0o644);
    expect(readFileSync(f.path)).toEqual(encrypted);
  },
);

test.skipIf(process.platform === 'win32')(
  'refuses symlinks without reading or replacing their targets',
  () => {
    const f = fixture();
    const target = join(f.input.dataDirectory, 'target');
    const encrypted = f.storage.encryptString(syntheticKey);
    writeFileSync(target, encrypted, { mode: 0o600 });
    symlinkSync(target, f.path);

    expect(() => f.resolve(f.input)).toThrow(VaultKeyError);
    expect(f.storage.decryptString).not.toHaveBeenCalled();
    expect(statSync(f.path).ino).toBe(statSync(target).ino);
    expect(readFileSync(target)).toEqual(encrypted);
  },
);

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'preserves an unreadable private key file even when the original environment key is supplied',
  () => {
    const f = fixture();
    f.resolve({ ...f.input, existingKey: syntheticKey });
    const encrypted = readFileSync(f.path);
    f.storage.encryptString.mockClear();
    chmodSync(f.path, 0o000);

    try {
      expect(() => f.resolve({ ...f.input, existingKey: syntheticKey })).toThrow(VaultKeyError);
      expect(statSync(f.path).mode & 0o777).toBe(0);
      expect(f.storage.encryptString).not.toHaveBeenCalled();
    } finally {
      chmodSync(f.path, 0o600);
    }
    expect(readFileSync(f.path)).toEqual(encrypted);
    expect(f.resolve(f.input)).toBe(syntheticKey);
  },
);

test.skipIf(process.platform === 'win32')('rejects a FIFO without blocking startup', () => {
  const f = fixture();
  execFileSync('mkfifo', [f.path]);
  expect(() => f.resolve(f.input)).toThrow(VaultKeyError);
  expect(f.storage.decryptString).not.toHaveBeenCalled();
  expect(statSync(f.path).isFIFO()).toBe(true);
});

test('rejects a directory in place of the key file', () => {
  const f = fixture();
  mkdirSync(f.path, { mode: 0o700 });
  expect(() => f.resolve(f.input)).toThrow(VaultKeyError);
  expect(statSync(f.path).isDirectory()).toBe(true);
  expect(readdirSync(f.path)).toEqual([]);
});

test.each(['encrypt', 'write', 'fsync'])(
  '%s failure leaves no published key or temporary file and permits retry',
  (stage) => {
    const f = fixture();
    const fail = () => {
      throw new Error('Synthetic persistence failure');
    };
    if (stage === 'encrypt') f.storage.encryptString.mockImplementationOnce(fail);
    if (stage === 'write') vi.mocked(writeFileSync).mockImplementationOnce(fail);
    if (stage === 'fsync') vi.mocked(fsyncSync).mockImplementationOnce(fail);

    expect(() => f.resolve({ ...f.input, existingKey: syntheticKey })).toThrow(VaultKeyError);
    expect(readdirSync(f.input.dataDirectory)).toEqual([]);
    expect(f.resolve({ ...f.input, existingKey: syntheticKey })).toBe(syntheticKey);
  },
);

test('atomic publication never overwrites a key created by another writer', () => {
  const f = fixture();
  const competingMaterial = f.storage.encryptString(otherSyntheticKey);
  const encrypt = f.storage.encryptString.getMockImplementation()!;
  f.storage.encryptString.mockImplementationOnce((value) => {
    writeFileSync(f.path, competingMaterial, { flag: 'wx', mode: 0o600 });
    return encrypt(value);
  });

  expect(() => f.resolve({ ...f.input, existingKey: syntheticKey })).toThrow(/No key was replaced/);
  expect(readFileSync(f.path)).toEqual(competingMaterial);
  expect(readdirSync(f.input.dataDirectory)).toEqual(['desktop-vault-key.bin']);
  expect(f.resolve(f.input)).toBe(otherSyntheticKey);
});
