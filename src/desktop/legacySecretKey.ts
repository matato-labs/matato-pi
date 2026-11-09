import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { SecretMigrationError } from '../storage/secretMigration.ts';

interface LegacyStorage {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend(): string;
  decryptString(value: Buffer): string;
}

/** Read PR73 key material only during an explicitly requested legacy migration. */
export function readLegacyDesktopKey(storage: LegacyStorage) {
  return (dataDirectory: string): string | undefined => {
    const file = openLegacyFile(dataDirectory);
    if (file === undefined) return;
    try {
      requirePrivateFile(file);
      requireOriginalStorage(storage);
      return storage.decryptString(readFileSync(file));
    } catch {
      throw new SecretMigrationError(
        'Cannot unlock desktop-vault-key.bin for migration. Use Electron with the original OS account and unlocked keyring. Preserve the file and database; no material was replaced.',
      );
    } finally {
      closeSync(file);
    }
  };
}

function openLegacyFile(dataDirectory: string): number | undefined {
  try {
    return openSync(
      join(dataDirectory, 'desktop-vault-key.bin'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
    throw new SecretMigrationError(
      'Cannot read desktop-vault-key.bin for migration. Preserve the file and database; restore private permissions and the original OS account.',
    );
  }
}

function requirePrivateFile(file: number): void {
  const stat = fstatSync(file);
  if (!stat.isFile()) throw new Error('Legacy key file must be regular');
  if (process.platform === 'win32') return;
  if ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.())
    throw new Error('Legacy key file must be private');
}

function requireOriginalStorage(storage: LegacyStorage): void {
  if (!storage.isEncryptionAvailable()) throw new Error('Original OS encryption unavailable');
  if (
    process.platform === 'linux' &&
    !['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(
      storage.getSelectedStorageBackend(),
    )
  )
    throw new Error('Original OS encryption unavailable');
}
