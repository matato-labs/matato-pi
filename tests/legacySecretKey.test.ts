import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import { readLegacyDesktopKey } from '../src/desktop/legacySecretKey.ts';

const directories: Array<string> = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'legacyDesktopKey-'));
  directories.push(directory);
  const path = join(directory, 'desktop-vault-key.bin');
  const storage = {
    isEncryptionAvailable: vi.fn(() => true),
    getSelectedStorageBackend: vi.fn(() => 'gnome_libsecret'),
    decryptString: vi.fn(() => Buffer.alloc(32, 73).toString('base64')),
  };

  return { directory, path, storage, read: readLegacyDesktopKey(storage) };
}

test('absent desktop material does not use Electron storage or create a replacement', () => {
  const f = fixture();
  expect(f.read(f.directory)).toBeUndefined();
  expect(f.storage.decryptString).not.toHaveBeenCalled();
});

test('legacy desktop material is read without rewriting or generating anything', () => {
  const f = fixture();
  writeFileSync(f.path, 'synthetic OS-encrypted material', { mode: 0o600 });
  expect(f.read(f.directory)).toBe(Buffer.alloc(32, 73).toString('base64'));
  expect(f.storage.decryptString).toHaveBeenCalledExactlyOnceWith(
    Buffer.from('synthetic OS-encrypted material'),
  );
  expect(readFileSync(f.path, 'utf8')).toBe('synthetic OS-encrypted material');
});

function applyFailure(f: ReturnType<typeof fixture>, failure: string): void {
  if (failure === 'unavailable') f.storage.isEncryptionAvailable.mockReturnValue(false);
  if (failure === 'locked')
    f.storage.decryptString.mockImplementation(() => {
      throw new Error('synthetic secret that must not reach errors');
    });
  if (failure === 'plaintext') f.storage.getSelectedStorageBackend.mockReturnValue('basic_text');
  if (failure === 'permissions' && process.platform !== 'win32') chmodSync(f.path, 0o644);
  if (failure === 'symlink') {
    const other = join(f.directory, 'other');
    writeFileSync(other, 'synthetic material', { mode: 0o600 });
    rmSync(f.path);
    symlinkSync(other, f.path);
  }
}

test.each(['unavailable', 'locked', 'plaintext', 'symlink', 'permissions'] as const)(
  'inaccessible legacy material fails closed: %s',
  (failure) => {
    const f = fixture();
    writeFileSync(f.path, 'synthetic material', { mode: 0o600 });
    applyFailure(f, failure);
    if ((failure === 'plaintext' || failure === 'permissions') && process.platform !== 'linux')
      return;
    expect(() => f.read(f.directory)).toThrow(/migration/);
    expect(readFileSync(f.path, 'utf8')).toBe('synthetic material');
  },
);
