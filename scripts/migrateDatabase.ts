import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { applicationPaths } from '../src/server/paths.js';
import { openDatabase } from '../src/storage/database.js';

export function migrateDatabase(): string {
  const { database } = applicationPaths({});
  const app = openDatabase(database);
  app.close();
  return database;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(`Database schema ready: ${migrateDatabase()}`);
}
