import { asc, eq } from 'drizzle-orm';
import type { SettingsRepository } from '../domain/settings/index.js';
import { type AppDatabase, sqlTimestamp } from './database.js';
import { secrets, settings } from './schema.js';

export function createSettingsRepository({ db }: AppDatabase): SettingsRepository {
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
    update(attributes) {
      get();
      return db
        .update(settings)
        .set({ ...attributes, updated_at: sqlTimestamp() })
        .where(eq(settings.id, 1))
        .returning()
        .get();
    },
    listSecrets: () =>
      db
        .select({ key: secrets.key, updated_at: secrets.updated_at })
        .from(secrets)
        .orderBy(asc(secrets.key))
        .all(),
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
    fetchSecret: (key) =>
      db.select({ ciphertext: secrets.ciphertext }).from(secrets).where(eq(secrets.key, key)).get()
        ?.ciphertext ?? null,
    deleteSecret(key) {
      db.delete(secrets).where(eq(secrets.key, key)).run();
    },
  };
}
