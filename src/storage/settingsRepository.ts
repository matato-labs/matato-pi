import { asc, eq } from 'drizzle-orm';

import type { SettingsRepository } from '../domain/settings/index.ts';

import { type AppDatabase, sqlTimestamp } from './database.ts';
import { secrets, settings } from './schema.ts';

/**
 * Creates the settings singleton and secret metadata persistence adapter.
 * @param database - Open application database.
 * @returns Settings, metadata, and explicit legacy migration operations.
 */
export function createSettingsRepository({ db }: AppDatabase) {
  /**
   * Reads settings, creating the singleton with schema defaults when absent.
   * @returns The settings record.
   * @throws If the singleton cannot be created or read.
   */
  const get = () => {
    const now = sqlTimestamp();

    db.insert(settings)
      .values({ id: 1, inserted_at: now, updated_at: now })
      .onConflictDoNothing()
      .run();

    const current = db.select().from(settings).where(eq(settings.id, 1)).get();

    if (!current) throw new Error('Settings singleton missing');

    return current;
  };

  return {
    get,

    /**
     * Updates settings after ensuring the singleton exists.
     * @param attributes - Settings fields to change.
     * @returns The updated settings record.
     */
    update(attributes) {
      get();

      return db
        .update(settings)
        .set({ ...attributes, updated_at: sqlTimestamp() })
        .where(eq(settings.id, 1))
        .returning()
        .get();
    },

    /**
     * Lists secret names and modification timestamps without reading ciphertext.
     * @returns Secret metadata in key order.
     */
    listSecrets: () =>
      db
        .select({ key: secrets.key, updated_at: secrets.updated_at })
        .from(secrets)
        .orderBy(asc(secrets.key))
        .all(),

    /**
     * Upserts metadata without clearing any pending legacy ciphertext.
     * @param key - Secret name.
     */
    upsertSecret(key: string) {
      const now = sqlTimestamp();

      db.insert(secrets)
        .values({ key, inserted_at: now, updated_at: now })
        .onConflictDoUpdate({ target: secrets.key, set: { updated_at: now } })
        .run();
    },

    /**
     * Removes a secret if present.
     * @param key - Secret name.
     * @returns Nothing.
     */
    deleteSecret(key: string) {
      db.delete(secrets).where(eq(secrets.key, key)).run();
    },
  } satisfies SettingsRepository;
}
