import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { onTestFinished, vi } from 'vitest';

import { createEncryption } from '../src/storage/encryption.ts';

export const syntheticKey = Buffer.alloc(32, 17).toString('base64');
export const otherSyntheticKey = Buffer.alloc(32, 29).toString('base64');

/** Creates an isolated directory removed only after the test's resources close. */
export function vaultDirectory() {
  const directory = mkdtempSync(join(tmpdir(), 'desktopVaultTest-'));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** Synthetic AES storage; never calls an OS keyring or uses machine credentials. */
export function syntheticStorage() {
  const encryption = createEncryption(Buffer.alloc(32, 83));
  return {
    isEncryptionAvailable: vi.fn(() => true),
    getSelectedStorageBackend: vi.fn(() => 'gnome_libsecret'),
    encryptString: vi.fn((value: string) => Buffer.from(encryption.encrypt('test-os-key', value))),
    decryptString: vi.fn((value: Buffer) => encryption.decrypt('test-os-key', value)),
  };
}
