import { DatabaseSync } from './runtimeCompat.mjs';
import { mkdirSync, readdirSync, readFileSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { safePath } from './storagePaths.mjs';

export function createPersistence({ root, trial, backend, owner }) {
  const base = safePath(join(root, trial, backend));
  const locations = { private: join(base, 'private', owner), global: join(base, 'global') };
  const databases = new Map();
  let closed = false;

  function directory(scope) {
    if (closed) throw new Error('Memory store is closed');
    const path = safePath(locations[scope]);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    return path;
  }

  function database(scope) {
    if (databases.has(scope)) return databases.get(scope);
    const db = new DatabaseSync(safePath(join(directory(scope), 'memory.sqlite')));
    db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY, text TEXT NOT NULL,
        scope TEXT NOT NULL, author TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, vector TEXT);
      CREATE VIRTUAL TABLE IF NOT EXISTS lexical USING fts5(id UNINDEXED, text);`);
    databases.set(scope, db);
    return db;
  }

  function records(scope, id) {
    if (backend !== 'file') {
      return id ? database(scope).prepare('SELECT * FROM memories WHERE id=?').all(id)
        : database(scope).prepare('SELECT * FROM memories').all();
    }
    const dir = directory(scope);
    const names = id ? [`${id}.json`] : readdirSync(dir).filter(name => name.endsWith('.json'));
    return names.flatMap(name => {
      const path = safePath(join(dir, name));
      try { return [JSON.parse(readFileSync(path, 'utf8'))]; }
      catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    });
  }

  function fileMutation(scope, id, action) {
    const lock = safePath(join(directory(scope), `${id}.lock`));
    // Fail explicitly on contention; never overwrite another process's mutation.
    mkdirSync(lock, { mode: 0o700 });
    try { return action(); } finally { rmdirSync(lock); }
  }

  function transaction(scope, action) {
    const db = database(scope);
    db.exec('BEGIN IMMEDIATE');
    try { const result = action(db); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function close() {
    closed = true;
    for (const db of databases.values()) db.close();
  }

  return { directory, database, records, fileMutation, transaction, close };
}
