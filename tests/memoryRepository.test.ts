import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { expect, test, vi } from 'vitest';

import { createMemoryService, type MemoryRecord } from '../src/domain/memory/index.js';
import { openDatabase } from '../src/storage/database.js';
import { createMemoryRepository } from '../src/storage/memoryRepository.js';
import { storageFixture, temporaryDirectory } from './storageFixtures.js';

function fixture() {
  const database = storageFixture();
  database.sqlite.exec(`
    INSERT INTO agents (id,name,inserted_at,updated_at) VALUES
      (1,'One','2026-01-01','2026-01-01'),(2,'Two','2026-01-01','2026-01-01');
    INSERT INTO remote_sessions (id,name,agent_id,status,inserted_at,updated_at) VALUES
      ('one','One',1,'idle','2026-01-01','2026-01-01'),('two','Two',2,'idle','2026-01-01','2026-01-01');
  `);
  const repository = createMemoryRepository(database);
  const insert = (id: string, text: string, changes: Partial<MemoryRecord> = {}) =>
    repository.insert({
      id,
      text,
      agent_id: 1,
      source_session_id: 'one',
      scope: 'private',
      revision: 1,
      inserted_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      ...changes,
    });

  return { database, repository, insert };
}

test('scopes before ranking, counts and limits; foreign records cannot alter results', () => {
  const { repository, insert } = fixture();
  insert('a', 'orchard apple');
  insert('b', 'orchard', { scope: 'global', agent_id: 2, source_session_id: 'two' });
  insert('c', 'unrelated', { updated_at: '2026-02-01T00:00:00.000Z' });
  const before = repository.search(1, { query: 'the orchard apple', limit: 1 });

  // Every meaningful term is required; partial evidence is not a match.
  expect(before).toMatchObject({ total: 3, matched: 1, fallback: false });
  expect(before.memories.map((memory) => memory.id)).toEqual(['a']);
  expect(repository.search(1, { query: 'orchard orchard apple', limit: 1 })).toEqual(before);
  expect(repository.search(1, { query: 'the and', limit: 1 })).toMatchObject({
    matched: 0,
    fallback: false,
    memories: [],
  });
  insert('foreign', 'orchard apple', {
    agent_id: 2,
    source_session_id: 'two',
    updated_at: '2099-01-01',
  });
  expect(repository.search(1, { query: 'the orchard apple', limit: 1 })).toEqual(before);
  expect(repository.getVisible(1, 'foreign')).toBeNull();
  expect(repository.search(1, { query: 'orchard', scope: 'private', limit: 10 })).toMatchObject({
    total: 2,
    matched: 1,
  });
  expect(repository.search(1, { query: 'orchard', scope: 'global', limit: 10 })).toMatchObject({
    total: 1,
    matched: 1,
  });
  expect(repository.search(1, { query: 'missing', limit: 2 })).toMatchObject({
    total: 3,
    matched: 0,
    fallback: false,
    memories: [],
  });
  expect(repository.search(1, { query: '  ', limit: 2 })).toMatchObject({
    matched: 3,
    fallback: false,
  });
  expect(
    repository.search(1, { query: 'ORCHARD', limit: 10 }).memories.map((memory) => memory.id),
  ).toEqual(['a', 'b']);
});

test('matches SQL metacharacters literally and bounds default recent browsing', () => {
  const { repository, insert } = fixture();
  insert('literal', "100%_ready 'quoted'");
  insert('other', '100 ready');
  expect(
    repository.search(1, { query: '%_', limit: 10 }).memories.map((memory) => memory.id),
  ).toEqual(['literal']);
  expect(repository.search(1, { query: "';DROP TABLE bot_memory;--", limit: 10 }).matched).toBe(0);
  for (let index = 0; index < 12; index++) insert(`extra${index}`, 'Other');
  const service = createMemoryService({
    repository,
    sessions: { canWriteGlobalMemory: () => false },
  });
  const caller = { agentId: 1, sessionId: 'one', generation: 'g' };

  expect(service.search(caller)).toMatchObject({ total: 14, matched: 14, fallback: false });
  expect(service.search(caller).memories).toHaveLength(5);
  expect(service.search(caller, { limit: 10 }).memories).toHaveLength(10);
});

test('normalizes Unicode consistently before matching, even beyond recent browse limits', () => {
  const { repository, insert } = fixture();
  insert('accent', 'ÉCLAIR');
  for (let index = 0; index < 12; index++) {
    insert(`newer${index}`, 'Unrelated', { updated_at: '2026-02-01T00:00:00.000Z' });
  }

  for (const query of ['ÉCLAIR', 'éclair', 'E\u0301CLAIR']) {
    const found = repository.search(1, { query, limit: 1 });
    expect(found).toMatchObject({ total: 13, matched: 1, fallback: false });
    expect(found.memories.map((memory) => memory.id)).toEqual(['accent']);
  }
  expect(repository.search(1, { query: 'ECLAIR', limit: 1 })).toMatchObject({
    matched: 0,
    fallback: false,
    memories: [],
  });
});

test('requires all literal Unicode terms within the visible scope before limiting', () => {
  const { repository, insert } = fixture();
  const ordinary = insert('ordinary', 'ÉCLAIR calibration code %_');
  insert('partial', 'ÉCLAIR submarine code', { scope: 'global' });
  insert('hidden', 'ÉCLAIR calibration code %_', { agent_id: 2, source_session_id: 'two' });

  expect(
    repository.search(1, { query: 'e\u0301clair calibration %_', scope: 'private', limit: 1 }),
  ).toEqual({ memories: [ordinary], total: 1, matched: 1, fallback: false });
  expect(repository.search(1, { query: 'ÉCLAIR submarine calibration', limit: 1 })).toEqual({
    memories: [],
    total: 2,
    matched: 0,
    fallback: false,
  });
  // An underspecified query can still find an ordinary code; search does not infer entities.
  expect(repository.search(1, { query: 'calibration code', limit: 1 }).memories).toEqual([
    ordinary,
  ]);
});

test('rechecks identity inside the create transaction after both connections observed absence', () => {
  const { database, repository } = fixture();
  const second = openDatabase(database.path);
  const caller = { agentId: 1, sessionId: 'one', generation: 'g' };
  const sessions = { canWriteGlobalMemory: () => false };

  try {
    const peer = createMemoryRepository(second);
    expect(repository.findIdentical(1, 'private', 'Café code')).toBeNull();
    expect(peer.findIdentical(1, 'private', 'Cafe\u0301 code')).toBeNull();
    database.sqlite.pragma('busy_timeout = 0');
    const findIdentical = peer.findIdentical;
    const lookup = vi.spyOn(peer, 'findIdentical').mockImplementation((agentId, scope, text) => {
      expect(second.sqlite.inTransaction).toBe(true);
      // The create holds a write reservation before lookup, not just a deferred transaction.
      expect(() => repository.transaction(() => undefined)).toThrow(/database is locked/);
      return findIdentical(agentId, scope, text);
    });
    const original = createMemoryService({ repository, sessions }).create(caller, {
      text: 'Café code',
    });

    expect(() =>
      createMemoryService({ repository: peer, sessions }).create(caller, {
        text: ' Cafe\u0301 code ',
      }),
    ).toThrow(expect.objectContaining({ code: 'duplicate', status: 409 }));
    expect(lookup).toHaveBeenCalledOnce();
    expect(repository.search(1, { limit: 10 }).memories).toEqual([original]);
    expect(peer.getVisible(1, original.id)).toEqual(original);
  } finally {
    second.close();
  }
});

test('uses CAS across connections, rolls back transactions and persists mutations', () => {
  const { database, repository, insert } = fixture();
  const original = insert('persist', 'Original');
  const second = openDatabase(database.path);

  try {
    const peer = createMemoryRepository(second);
    expect(peer.getVisible(1, original.id)).toEqual(original);
    expect(
      repository.update(2, {
        id: original.id,
        revision: 1,
        text: 'Foreign',
        updated_at: '2026-02-01',
      }),
    ).toBeNull();
    expect(repository.delete(2, original.id, 1)).toBe(false);
    const changed = repository.update(1, {
      id: original.id,
      revision: 1,
      text: 'Changed',
      updated_at: '2026-02-01',
    });

    expect(changed).toMatchObject({ revision: 2, text: 'Changed', source_session_id: 'one' });
    expect(
      peer.update(1, { id: original.id, revision: 1, text: 'Stale', updated_at: '2026-03-01' }),
    ).toBeNull();
    expect(peer.delete(1, original.id, 1)).toBe(false);
    expect(() =>
      peer.transaction(() => {
        peer.update(1, {
          id: original.id,
          revision: 2,
          text: 'Rollback',
          updated_at: '2026-03-01',
        });
        peer.insert({ ...original, id: 'rollback' });
        throw new Error('Rollback');
      }),
    ).toThrow();
    expect(repository.getVisible(1, original.id)).toEqual(changed);
    expect(repository.getVisible(1, 'rollback')).toBeNull();
  } finally {
    second.close();
  }
  const reopened = openDatabase(database.path);

  try {
    const persisted = createMemoryRepository(reopened);
    expect(persisted.getVisible(1, original.id)).toMatchObject({ text: 'Changed', revision: 2 });
    expect(persisted.delete(1, original.id, 2)).toBe(true);
    expect(repository.getVisible(1, original.id)).toBeNull();
  } finally {
    reopened.close();
  }
});

test('enforces database scope, integer revision and provenance foreign keys', () => {
  const { database, insert } = fixture();
  expect(() => insert('scope', 'Text', { scope: JSON.parse('"bad"') as 'private' })).toThrow(
    /bot_memory_scope/,
  );
  for (const revision of [0, -1, 1.5])
    expect(() => insert(`revision${revision}`, 'Text', { revision })).toThrow(
      /bot_memory_revision/,
    );
  expect(() => insert('agent', 'Text', { agent_id: 999 })).toThrow(/FOREIGN KEY/);
  expect(() => insert('source', 'Text', { source_session_id: 'missing' })).toThrow(/FOREIGN KEY/);
  insert('retained', 'Retained');
  expect(() =>
    database.sqlite.prepare('DELETE FROM remote_sessions WHERE id = ?').run('one'),
  ).toThrow(/FOREIGN KEY/);
  expect(() => database.sqlite.prepare('DELETE FROM agents WHERE id = ?').run(1)).toThrow(
    /FOREIGN KEY/,
  );
  expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

test('incremental migration preserves the previous schema and data without a baseline', () => {
  const root = temporaryDirectory();
  const migrations = join(root, 'migrations');
  cpSync(resolve('src/storage/migrations'), migrations, { recursive: true });
  const journalPath = join(migrations, 'meta/_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: Array<{ idx: number }>;
  };
  journal.entries = journal.entries.filter((entry) => entry.idx < 5);
  writeFileSync(journalPath, JSON.stringify(journal));
  const path = join(root, 'previous.sqlite3');
  const previous = new Database(path);

  try {
    migrate(drizzle(previous), { migrationsFolder: migrations });
    previous.exec(
      "INSERT INTO agents (id,name,inserted_at,updated_at) VALUES (1,'Keep','2026-01-01','2026-01-01'); INSERT INTO remote_sessions (id,name,agent_id,status,inserted_at,updated_at) VALUES ('keep','Keep',1,'idle','2026-01-01','2026-01-01')",
    );
    expect(previous.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(5);
  } finally {
    previous.close();
  }
  const upgraded = openDatabase(path);

  try {
    expect(upgraded.sqlite.prepare('SELECT name FROM agents').all()).toEqual([{ name: 'Keep' }]);
    expect(upgraded.sqlite.prepare('SELECT id FROM remote_sessions').all()).toEqual([
      { id: 'keep' },
    ]);
    expect(upgraded.sqlite.prepare('SELECT * FROM bot_memory').all()).toEqual([]);
    expect(upgraded.sqlite.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(6);
  } finally {
    upgraded.close();
  }
});
