import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import { createEncryption, decodeEncryptionKey } from '../storage/encryption.ts';

interface SecureStorage {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend(): string;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

interface VaultKeyInput {
  dataDirectory: string;
  existingKey: string | undefined;
  secrets: Array<{ key: string; ciphertext: Uint8Array }>;
}

export class VaultKeyError extends Error {}

function readStoredKey(path: string, storage: SecureStorage): string | undefined {
  let file: number;
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
    throw error;
  }
  try {
    requirePrivateFile(file);
    return storage.decryptString(readFileSync(file));
  } finally {
    closeSync(file);
  }
}

function requirePrivateFile(file: number) {
  const stat = fstatSync(file);
  if (!stat.isFile()) throw new Error('Key file must be a regular file');
  if (process.platform === 'win32') return;
  if ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.())
    throw new Error('Key file must be private and owned by the current user');
}

function persistKey(path: string, encrypted: Buffer) {
  const temporary = `${path}.${randomBytes(12).toString('hex')}.tmp`;
  const file = openSync(temporary, 'wx', 0o600);
  try {
    writeFileSync(file, encrypted);
    fsyncSync(file);
    // Publish complete material without ever replacing an existing key file.
    linkSync(temporary, path);
  } finally {
    closeSync(file);
    unlinkSync(temporary);
  }
  if (process.platform !== 'win32') {
    const directory = openSync(dirname(path), constants.O_RDONLY);
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
  }
}

/**
 * Resolve a desktop vault key using OS encryption, without replacing existing key material.
 * @param storage - Electron safeStorage, called only after app readiness.
 * @returns A resolver run under the application's data lock before services start.
 */
export function desktopVaultKey(storage: SecureStorage) {
  return (input: VaultKeyInput): string => {
    try {
      return resolveKey(storage, input);
    } catch (error) {
      if (error instanceof VaultKeyError) throw error;
      throw new VaultKeyError(
        'Could not read or save the OS-protected vault key. Unlock the OS keyring and check private permissions for desktop-vault-key.bin in the application data directory. Preserve this file and the database; restore them with the original OS account if needed. No key was replaced.',
      );
    }
  };
}

function requireSecureStorage(storage: SecureStorage) {
  const supportedBackend =
    process.platform !== 'linux' ||
    ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(
      storage.getSelectedStorageBackend(),
    );
  if (!storage.isEncryptionAvailable() || !supportedBackend)
    throw new VaultKeyError(
      'OS secure storage is unavailable. Unlock or configure the OS keyring and restart. Linux basic_text storage is not supported. For headless use, supply MATATO_PI_SECRETS_KEY to the backend instead.',
    );
}

function resolveKey(storage: SecureStorage, input: VaultKeyInput): string {
  requireSecureStorage(storage);
  if (input.existingKey !== undefined) {
    try {
      decodeEncryptionKey(input.existingKey);
    } catch {
      throw new VaultKeyError('MATATO_PI_SECRETS_KEY must be a base64-encoded 32-byte key.');
    }
  }
  const path = join(input.dataDirectory, 'desktop-vault-key.bin');
  const stored = readStoredKey(path, storage);
  const resolved = selectKey(input, stored);
  const encryption = createEncryption(decodeEncryptionKey(resolved));
  try {
    for (const secret of input.secrets) encryption.decrypt(secret.key, secret.ciphertext);
  } catch {
    throw new VaultKeyError(
      'The vault key cannot unlock all existing secrets. Restore the original MATATO_PI_SECRETS_KEY or matching OS-protected key and database backup. No key was saved or replaced.',
    );
  }
  if (stored === undefined) persistKey(path, storage.encryptString(resolved));
  return resolved;
}

function selectKey(input: VaultKeyInput, stored: string | undefined): string {
  if (stored !== undefined && input.existingKey !== undefined && stored !== input.existingKey)
    throw new VaultKeyError(
      'MATATO_PI_SECRETS_KEY conflicts with the OS-protected vault key. Restart with the original matching key or remove the environment override. No key was replaced.',
    );

  const key = input.existingKey ?? stored;
  if (key === undefined && input.secrets.length > 0)
    throw new VaultKeyError(
      'Existing vault secrets need their original key. Launch this same data directory once with the original MATATO_PI_SECRETS_KEY and an unlocked OS keyring to save it securely. Do not delete the database or generate a replacement key.',
    );

  return key ?? randomBytes(32).toString('base64');
}
