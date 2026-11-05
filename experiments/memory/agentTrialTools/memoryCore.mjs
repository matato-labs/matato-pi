import { cosine, terms, loadRuntimeEmbedder } from './runtimeCompat.mjs';
import { renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { safePath } from './storagePaths.mjs';
import { createPersistence } from './storagePersistence.mjs';
import { randomUUID } from 'node:crypto';

const identifier = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const resultLimit = 5;

function validId(value, label) {
  if (typeof value !== 'string' || !identifier.test(value)) throw new Error(`Invalid ${label}`);
  return value;
}

export function configFromEnv(env = process.env) {
  const owner = validId(env.MATATO_PI_AGENT_ID, 'bot identity');
  const trial = validId(env.MEMORY_TRIAL_NAMESPACE, 'trial namespace');
  const backend = env.MEMORY_TRIAL_BACKEND;
  if (!['file', 'fts', 'vector'].includes(backend)) throw new Error('Invalid memory backend');
  const root = safePath(env.MEMORY_TRIAL_ROOT);
  return { owner, trial, backend, root };
}

async function localEmbedder() {
  // loadEmbedder reads this at initialization; force offline before its first await.
  process.env.MEMORY_OFFLINE = '1';
  return loadRuntimeEmbedder();
}

function publicRecord(record) {
  const { id, text, scope, author, createdAt, updatedAt } = record;
  return { id, text, scope, author, createdAt, updatedAt };
}

function order(left, right) {
  return (right.score ?? 0) - (left.score ?? 0) || left.scope.localeCompare(right.scope) || left.id.localeCompare(right.id);
}

function validateWrite({ id, text, scope, extra }) {
  validId(id, 'memory id');
  if (Object.keys(extra).length || !['private', 'global'].includes(scope)) throw new Error('Invalid write parameters');
  if (typeof text !== 'string' || !text.trim() || text.length > 8000 || text.includes('\0')) throw new Error('Invalid memory text');
}

function validateSearch(query, extra) {
  if (Object.keys(extra).length || typeof query !== 'string' || !query.trim() || query.length > 2000 || query.includes('\0')) throw new Error('Invalid search query');
}

function nextRecord(previous, values) {
  if (previous && previous.author !== values.author) throw new Error('Only the author can update a global memory');
  const now = new Date().toISOString();
  return { ...values, createdAt: previous?.createdAt ?? now, updatedAt: now };
}

function lexicalResults(database, query) {
  const words = terms(query);
  const match = words.map(word => `"${word}"`).join(' OR ');
  if (!match) return [];
  return ['private', 'global'].flatMap(scope => database(scope).prepare(
    'SELECT memories.* FROM memories JOIN lexical ON memories.id=lexical.id WHERE lexical MATCH ?',
  ).all(match)).map(record => ({ ...publicRecord(record),
    score: words.filter(word => terms(record.text).includes(word)).length,
  })).filter(record => record.score > 0).sort(order).slice(0, resultLimit);
}

export function createMemoryStore(config, embedderFactory = localEmbedder) {
  const { owner, trial, backend, root } = configFromEnv({
    MATATO_PI_AGENT_ID: config.owner, MEMORY_TRIAL_NAMESPACE: config.trial,
    MEMORY_TRIAL_BACKEND: config.backend, MEMORY_TRIAL_ROOT: config.root,
  });
  const persistence = createPersistence({ owner, trial, backend, root });
  const { directory, database, records, fileMutation, transaction } = persistence;
  let embedder;
  let closed = false;

  async function embed(text) {
    embedder ??= embedderFactory();
    return (await (await embedder).embed([text]))[0];
  }

  async function write({ id, text, scope = 'private', ...extra }) {
    validateWrite({ id, text, scope, extra });
    const vector = backend === 'vector' ? JSON.stringify(await embed(text)) : null;
    const next = previous => nextRecord(previous, { id, text, scope, author: owner });
    if (backend === 'file') return fileMutation(scope, id, () => {
      const record = next(records(scope, id)[0]);
      const path = safePath(join(directory(scope), `${id}.json`));
      const temporary = safePath(join(directory(scope), `${randomUUID()}.tmp`));
      writeFileSync(temporary, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
      renameSync(temporary, path);
      return record;
    });
    return transaction(scope, db => {
      const record = next(db.prepare('SELECT * FROM memories WHERE id=?').get(id));
      db.prepare('INSERT OR REPLACE INTO memories VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, text, scope, owner, record.createdAt, record.updatedAt, vector);
      db.prepare('DELETE FROM lexical WHERE id=?').run(id);
      db.prepare('INSERT INTO lexical VALUES (?, ?)').run(id, text);
      return record;
    });
  }

  async function search({ query, ...extra }) {
    validateSearch(query, extra);
    if (backend === 'file') return ['private', 'global'].flatMap(scope => records(scope).map(publicRecord)).sort(order);
    if (backend === 'vector') {
      const vector = await embed(query);
      return ['private', 'global'].flatMap(scope => records(scope))
        .map(record => ({ ...publicRecord(record), score: cosine(vector, JSON.parse(record.vector)) }))
        .sort(order).slice(0, resultLimit);
    }
    return lexicalResults(database, query);
  }

  function remove({ id, ...extra }) {
    validId(id, 'memory id');
    if (Object.keys(extra).length) throw new Error('Invalid delete parameters');
    const scope = records('private', id).length ? 'private' : 'global';
    if (backend === 'file') return fileMutation(scope, id, () => {
      const record = records(scope, id)[0];
      if (!record) return { id, deleted: false };
      if (record.author !== owner) throw new Error('Only the author can delete a global memory');
      unlinkSync(safePath(join(directory(scope), `${id}.json`)));
      return { id, deleted: true, scope };
    });
    return transaction(scope, db => {
      const record = db.prepare('SELECT * FROM memories WHERE id=?').get(id);
      if (!record) return { id, deleted: false };
      if (record.author !== owner) throw new Error('Only the author can delete a global memory');
      db.prepare('DELETE FROM memories WHERE id=?').run(id);
      db.prepare('DELETE FROM lexical WHERE id=?').run(id);
      return { id, deleted: true, scope };
    });
  }

  async function close() {
    if (closed) return;
    closed = true;
    persistence.close();
    if (embedder) await (await embedder).dispose();
  }

  return { write, search, remove, close };
}
