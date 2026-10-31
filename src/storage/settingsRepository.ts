import { asc, eq } from 'drizzle-orm';

import type { SettingsRepository } from '../domain/settings/index.js';

import { type AppDatabase, sqlTimestamp } from './database.js';
import { secrets, settings } from './schema.js';

/**
 * Creates the settings singleton and encrypted-secret persistence adapter.
 * @param database - Open application database.
 * @returns Settings and ciphertext storage operations; no plaintext encryption occurs here.
 */
export function createSettingsRepository({ db }: AppDatabase): SettingsRepository {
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
     * Inserts or replaces ciphertext while preserving its original insertion time.
     * @param key - Secret name.
     * @param ciphertext - Already encrypted bytes to copy and store.
     * @returns Nothing.
     */
    putSecret(key, ciphertext) {
      const now = sqlTimestamp();
      const encrypted = Buffer.from(ciphertext);

      db.insert(secrets)
        .values({ key, ciphertext: encrypted, inserted_at: now, updated_at: now })
        .onConflictDoUpdate({
          target: secrets.key,
          set: { ciphertext: encrypted, updated_at: now },
        })
        .run();
    },

    /**
     * Reads encrypted bytes without decrypting them.
     * @param key - Secret name.
     * @returns Stored ciphertext, or null when absent.
     */
    fetchSecret: (key) =>
      db.select({ ciphertext: secrets.ciphertext }).from(secrets).where(eq(secrets.key, key)).get()
        ?.ciphertext ?? null,

    /**
     * Removes a secret if present.
     * @param key - Secret name.
     * @returns Nothing.
     */
    deleteSecret(key) {
      db.delete(secrets).where(eq(secrets.key, key)).run();
    },
  };
}
