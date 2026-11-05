import { DatabaseSync } from 'node:sqlite';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const stopWords = new Set('a an the is are was my i me for of to in on at do does should which what how it with and or'.split(' '));

export function terms(text) {
  return [...new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(term => !stopWords.has(term)))];
}

export function visible(record, bot) {
  return record.scope === 'global' || record.scope === bot;
}

export async function writeScopes(directory, records) {
  await mkdir(directory, { recursive: true });

  for (const scope of ['global', 'alpha', 'beta']) {
    const text = records.filter(record => record.scope === scope).map(record => JSON.stringify(record)).join('\n');
    await writeFile(join(directory, `${scope}.jsonl`), `${text}\n`);
  }
}

export async function readScoped(directory, bot) {
  if (!['alpha', 'beta'].includes(bot)) throw new Error('Invalid synthetic bot scope');

  const files = await Promise.all(['global', bot].map(scope => readFile(join(directory, `${scope}.jsonl`), 'utf8')));
  return files.flatMap(text => text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)));
}

export function lexicalScan(records, text, k) {
  const queryTerms = terms(text);

  return records.map(record => {
    const words = new Set(terms(record.text));
    return { ...record, score: queryTerms.filter(term => words.has(term)).length };
  }).filter(record => record.score > 0).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, k);
}

export function cosine(left, right) {
  if (left.length !== right.length || left.length === 0) throw new Error('Invalid vector dimensions');

  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;

  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] ** 2;
    rightNorm += right[index] ** 2;
  }

  return leftNorm && rightNorm ? dot / Math.sqrt(leftNorm * rightNorm) : 0;
}

export function reciprocalRankFusion(lexical, vectors, k) {
  const scores = new Map();

  for (const ranking of [lexical, vectors]) {
    ranking.forEach((record, index) => {
      const previous = scores.get(record.id);
      scores.set(record.id, { ...record, score: (previous?.score ?? 0) + 1 / (60 + index + 1) });
    });
  }

  return [...scores.values()].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, k);
}

export class MemoryIndex {
  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE memories (id TEXT PRIMARY KEY, scope TEXT NOT NULL, text TEXT NOT NULL, vector BLOB);
      CREATE INDEX memories_scope ON memories(scope);
      CREATE VIRTUAL TABLE lexical USING fts5(id UNINDEXED, scope UNINDEXED, text);
    `);
  }

  upsert(record, vector = null) {
    const blob = vector ? Buffer.from(new Float32Array(vector).buffer) : null;
    this.db.prepare('INSERT OR REPLACE INTO memories VALUES (?, ?, ?, ?)').run(record.id, record.scope, record.text, blob);
    this.db.prepare('DELETE FROM lexical WHERE id = ?').run(record.id);
    this.db.prepare('INSERT INTO lexical VALUES (?, ?, ?)').run(record.id, record.scope, record.text);
  }

  delete(id) {
    this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM lexical WHERE id = ?').run(id);
  }

  transaction(action) {
    this.db.exec('BEGIN');
    try {
      action();
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  setVector(id, vector) {
    this.db.prepare('UPDATE memories SET vector = ? WHERE id = ?').run(Buffer.from(new Float32Array(vector).buffer), id);
  }

  fts(bot, text, k) {
    const match = terms(text).map(term => `"${term}"`).join(' OR ');
    if (!match) return [];

    return this.db.prepare(`SELECT id, scope, text, bm25(lexical) AS score FROM lexical
      WHERE lexical MATCH ? AND scope IN ('global', ?) ORDER BY score, id LIMIT ?`).all(match, bot, k);
  }

  vector(bot, queryVector, k) {
    const rows = this.db.prepare("SELECT * FROM memories WHERE scope IN ('global', ?) AND vector IS NOT NULL").all(bot);

    return rows.map(({ vector, ...record }) => {
      const copy = Uint8Array.from(vector);
      return { ...record, score: cosine(queryVector, new Float32Array(copy.buffer)) };
    }).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, k);
  }

  close() {
    this.db.close();
  }
}

export function promptCharacters(records) {
  return JSON.stringify(records.map(({ id, scope, text }) => ({ id, scope, text }))).length;
}
