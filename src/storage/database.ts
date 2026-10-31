import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from './schema.js';
import { observeQueries, type QueryObserver } from './queryMetrics.js';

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
    return { db, sqlite, close: () => sqlite.close() };
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

export type AppDatabase = ReturnType<typeof openDatabase>;
export function sqlTimestamp(date = new Date()): string {
  return date.toISOString();
}
