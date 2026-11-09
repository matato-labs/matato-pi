import { isNotNull } from 'drizzle-orm';

import type { SecretStorePort } from '../domain/settings/index.ts';

import type { AppDatabase } from './database.ts';
import { createEncryption, decodeEncryptionKey } from './encryption.ts';
import { secrets } from './schema.ts';

export class SecretMigrationError extends Error {}

export interface SecretMigrationOptions {
  enabled: boolean;
  dataDirectory: string;
  readDesktopKey?: (dataDirectory: string) => string | undefined;
}

type LegacyRow = { key: string; ciphertext: Buffer | null };
type SecretValue = { key: string; value: string };

/** Copy authenticated legacy values before atomically retiring their ciphertext. */
export function migrateSecrets(
  database: AppDatabase,
  store: SecretStorePort,
  options: SecretMigrationOptions,
): void {
  const rows = database.db.select().from(secrets).where(isNotNull(secrets.ciphertext)).all();
  if (rows.length === 0) return;
  if (!options.enabled)
    throw new SecretMigrationError(
      'Legacy secrets require explicit migration. Back up the database and original key material. Restart this same data directory with MATATO_PI_MIGRATE_SECRETS=1 and the original MATATO_PI_SECRETS_KEY, or use Electron with its original desktop-vault-key.bin. Unlock the native credential service first. No legacy secrets were removed.',
    );

  try {
    const values = readLegacyValues(rows, options);
    copyValues(store, values);
    retireCiphertext(database, rows);
  } catch (error) {
    if (error instanceof SecretMigrationError) throw error;
    throw new SecretMigrationError(
      'Secret migration failed. Unlock or configure the persistent native credential service and verify the original key and intact database. Legacy ciphertext and desktop key material remain unchanged; successfully copied native values are safe to retry. No replacement key was generated.',
    );
  }
}

function readLegacyValues(
  rows: Array<LegacyRow>,
  options: SecretMigrationOptions,
): Array<SecretValue> {
  const desktopKey = options.readDesktopKey?.(options.dataDirectory);
  const environmentKey = process.env.MATATO_PI_SECRETS_KEY;
  if (desktopKey !== undefined && environmentKey !== undefined && desktopKey !== environmentKey)
    throw new SecretMigrationError(
      'The migration key conflicts with desktop-vault-key.bin. Restore matching original key material; no legacy secrets were removed.',
    );
  const key = desktopKey ?? environmentKey;
  if (key === undefined)
    throw new SecretMigrationError(
      'Migration needs the original MATATO_PI_SECRETS_KEY, or Electron with its original desktop-vault-key.bin. Preserve the database and key material. No replacement key will be generated.',
    );
  const encryption = createEncryption(decodeEncryptionKey(key));
  return rows.map((row) => {
    if (row.ciphertext === null) throw new Error('Legacy ciphertext missing');
    return { key: row.key, value: encryption.decrypt(row.key, row.ciphertext) };
  });
}

function copyValues(store: SecretStorePort, values: Array<SecretValue>): void {
  // Authenticate every row and check every destination before making any writes.
  values.forEach(({ key, value }) => {
    const current = store.get(key);
    if (current !== null && current !== value)
      throw new SecretMigrationError(
        'Migration found a conflicting native credential. Preserve both stores and resolve the conflict before retrying. No native value was overwritten and no legacy secrets were removed.',
      );
  });
  values.forEach(({ key, value }) => {
    if (store.get(key) === null) store.set(key, value);
    if (store.get(key) !== value) throw new Error('Native credential verification failed');
  });
  values.forEach(({ key, value }) => {
    if (store.get(key) !== value) throw new Error('Native credential verification failed');
  });
}

function retireCiphertext(database: AppDatabase, rows: Array<LegacyRow>): void {
  database.db.transaction((transaction) => {
    const current = transaction.select().from(secrets).where(isNotNull(secrets.ciphertext)).all();
    if (
      current.length !== rows.length ||
      current.some((row) => {
        const original = rows.find((candidate) => candidate.key === row.key);
        return !original?.ciphertext || !row.ciphertext?.equals(original.ciphertext);
      })
    )
      throw new Error('Legacy secrets changed during migration');
    transaction
      .update(secrets)
      .set({ ciphertext: null })
      .where(isNotNull(secrets.ciphertext))
      .run();
  });
}
