import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as schema from './schema.ts';
import { observeQueries, type QueryObserver } from './queryMetrics.ts';

/**
 * Opens SQLite, enables safety pragmas, and applies pending Drizzle migrations.
 * @param path - SQLite file path, or `:memory:` for a transient database.
 * @param options - Optional query observation callback.
 * @returns Database handles and a close operation; the caller owns their lifetime.
 * @throws If opening, configuration, or migration fails; closes the handle after setup failure.
 */
export function openDatabase(path: string, options: { onQuery?: QueryObserver } = {}) {
  const sqlite = new Database(path);

  try {
    sqlite.pragma('foreign_keys = ON');
    sqlite.pragma('busy_timeout = 5000');

    const db = drizzle(sqlite, { schema });
    migrate(db, {
      migrationsFolder: join(dirname(fileURLToPath(import.meta.url)), '../storage/migrations'),
    });

    sqlite.pragma('journal_mode = WAL');
    if (options.onQuery) observeQueries(sqlite, options.onQuery);

    return {
      db,
      sqlite,
      /**
       * Closes the SQLite connection.
       * @returns The closed SQLite handle.
       * @throws If SQLite cannot close the connection.
       */
      close: () => sqlite.close(),
    };
  } catch (error) {
    sqlite.close();

    throw error;
  }
}

export type AppDatabase = ReturnType<typeof openDatabase>;

/**
 * Formats a date as the UTC ISO timestamp used by storage records.
 * @param date - Date to format; defaults to the current time.
 * @returns An ISO 8601 timestamp.
 * @throws {RangeError} If the date is invalid.
 */
export function sqlTimestamp(date = new Date()): string {
  return date.toISOString();
}
