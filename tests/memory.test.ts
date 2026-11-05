import { expect, test, vi } from 'vitest';

import { createMemoryService, MemoryError, type MemoryCaller } from '../src/domain/memory/index.js';
import { createMemoryRepository } from '../src/storage/memoryRepository.js';
import { storageFixture } from './storageFixtures.js';

function fixture() {
  const database = storageFixture();
  database.sqlite.exec(`
    INSERT INTO agents (id,name,inserted_at,updated_at) VALUES
      (1,'One','2026-01-01','2026-01-01'),(2,'Two','2026-01-01','2026-01-01');
    INSERT INTO remote_sessions (id,name,agent_id,status,inserted_at,updated_at) VALUES
      ('one','One',1,'idle','2026-01-01','2026-01-01'),('two','Two',2,'idle','2026-01-01','2026-01-01');
  `);
  const caller: MemoryCaller = { agentId: 1, sessionId: 'one', generation: 'generation' };
  const foreign: MemoryCaller = { agentId: 2, sessionId: 'two', generation: 'generation' };
  let permission = false;
  const repository = createMemoryRepository(database);
  const service = createMemoryService({
    repository,
    sessions: {
      canWriteGlobalMemory: (value) => {
        expect([caller, foreign]).toContain(value);
        return permission;
      },
    },
  });

  return {
    database,
    repository,
    service,
    caller,
    foreign,
    grant: (value: boolean) => {
      permission = value;
    },
  };
}

function error(code: string, status: number) {
  return expect.objectContaining({ name: 'MemoryError', code, status });
}

test('creates opaque IDs, preserves exact text and trusted provenance, and keeps scope immutable', () => {
  const { service, caller } = fixture();
  const text = '  résumé 🌳\n';
  const memory = service.create(caller, { text });

  expect(memory).toMatchObject({
    agent_id: 1,
    source_session_id: 'one',
    scope: 'private',
    text,
    revision: 1,
  });
  expect(memory.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(new Date(memory.inserted_at).toISOString()).toBe(memory.inserted_at);
  const changes = {
    id: memory.id,
    revision: 1,
    text: 'Changed',
    scope: 'global',
    source_session_id: 'forged',
    agent_id: 2,
  };
  const updated = service.update({ ...caller, sessionId: 'later' }, changes);

  expect(updated).toMatchObject({
    id: memory.id,
    inserted_at: memory.inserted_at,
    source_session_id: 'one',
    scope: 'private',
    text: 'Changed',
    revision: 2,
  });
  expect(() => service.update(caller, { id: memory.id, revision: 1, text: 'Stale' })).toThrow(
    error('revision_conflict', 409),
  );
  expect(() => service.delete(caller, { id: memory.id, revision: 1 })).toThrow(
    error('revision_conflict', 409),
  );
  expect(service.delete(caller, { id: memory.id, revision: 2 })).toEqual({
    id: memory.id,
    deleted: true,
    revision: 2,
  });
  expect(() => service.delete(caller, { id: memory.id, revision: 2 })).toThrow(
    error('not_found', 404),
  );
});

test('hides foreign private IDs and requires current permission plus global authorship', () => {
  const { service, caller, foreign, grant } = fixture();
  const privateMemory = service.create(foreign, { text: 'Secret' });

  for (const id of [privateMemory.id, 'missing']) {
    expect(() => service.update(caller, { id, revision: 1, text: 'No' })).toThrow(
      error('not_found', 404),
    );
    expect(() => service.delete(caller, { id, revision: 1 })).toThrow(error('not_found', 404));
  }
  expect(() => service.create(caller, { text: 'Shared', scope: 'global' })).toThrow(
    error('global_permission', 403),
  );
  grant(true);
  const global = service.create(caller, { text: 'Shared', scope: 'global' });

  expect(service.search(foreign).memories).toContainEqual(global);
  expect(() => service.update(foreign, { id: global.id, revision: 1, text: 'No' })).toThrow(
    error('foreign_global_author', 403),
  );
  expect(() => service.delete(foreign, { id: global.id, revision: 1 })).toThrow(
    error('foreign_global_author', 403),
  );
  grant(false);
  expect(() => service.update(caller, { id: global.id, revision: 1, text: 'No' })).toThrow(
    error('global_permission', 403),
  );
  expect(() => service.delete(caller, { id: global.id, revision: 1 })).toThrow(
    error('global_permission', 403),
  );
  grant(true);
  expect(service.update(caller, { id: global.id, revision: 1, text: 'Allowed' }).revision).toBe(2);
  expect(service.delete(caller, { id: global.id, revision: 2 }).deleted).toBe(true);
});

test('blocks only NFC and outer-trim identical creates without changing stored data', () => {
  const { service, repository, caller, foreign } = fixture();
  const original = service.create(caller, { text: '  Café calibration  code\n' });

  for (const text of ['  Café calibration  code\n', 'Cafe\u0301 calibration  code']) {
    expect(() => service.create({ ...caller, sessionId: 'later' }, { text })).toThrow(
      error('duplicate', 409),
    );
    expect(repository.getVisible(caller.agentId, original.id)).toEqual(original);
    expect(service.search(caller).memories).toEqual([original]);
  }
  expect(service.create(caller, { text: 'café calibration  code' }).id).not.toBe(original.id);
  expect(service.create(caller, { text: 'Café calibration code' }).id).not.toBe(original.id);
  const foreignMemory = service.create(foreign, { text: original.text });
  expect(foreignMemory.agent_id).toBe(foreign.agentId);
  expect(service.search(foreign).memories).toEqual([foreignMemory]);
  expect(service.search(caller).total).toBe(3);
});

test('validates and checks current global grant before identity lookup across global authors', () => {
  const { service, repository, caller, foreign, grant } = fixture();
  grant(true);
  const global = service.create(foreign, { text: 'Shared exact code', scope: 'global' });
  const lookup = vi.spyOn(repository, 'findIdentical');
  grant(false);

  expect(() => service.create(caller, { text: global.text, scope: 'global' })).toThrow(
    error('global_permission', 403),
  );
  expect(lookup).not.toHaveBeenCalled();
  grant(true);
  expect(() => service.create(caller, { text: '\0', scope: 'global' })).toThrow(
    error('invalid', 400),
  );
  expect(lookup).not.toHaveBeenCalled();
  expect(() => service.create(caller, { text: global.text, scope: 'global' })).toThrow(
    error('duplicate', 409),
  );
  expect(service.search(caller).memories).toEqual([global]);
  expect(service.create(caller, { text: global.text }).scope).toBe('private');
});

test('validates exact UTF-8 byte bounds, NULs, blank content, limits, scopes and revisions', () => {
  const { service, caller } = fixture();
  const exact = '😀'.repeat(512);
  expect(service.create(caller, { text: exact }).text).toBe(exact);
  const memory = service.create(caller, { text: 'Valid' });

  for (const text of ['', ' \n ', 'a\0b', '\uD800', '\uDC00', exact + 'a']) {
    expect(() => service.create(caller, { text })).toThrow(MemoryError);
    expect(() => service.update(caller, { id: memory.id, revision: 1, text })).toThrow(
      error('invalid', 400),
    );
  }
  expect(() => service.search(caller, { query: '😀'.repeat(64) })).not.toThrow();
  for (const query of ['😀'.repeat(64) + 'a', '\0', '\uD800', '\uDC00']) {
    expect(() => service.search(caller, { query })).toThrow(error('invalid', 400));
  }
  for (const limit of [0, -1, 11, 1.5, NaN, Infinity]) {
    expect(() => service.search(caller, { limit })).toThrow(error('invalid', 400));
  }
  for (const id of ['', JSON.parse('42') as string]) {
    expect(() => service.delete(caller, { id, revision: 1 })).toThrow(error('invalid', 400));
  }
  for (const text of [JSON.parse('null') as string, JSON.parse('42') as string]) {
    expect(() => service.create(caller, { text })).toThrow(error('invalid', 400));
    expect(() => service.search(caller, { query: text })).toThrow(error('invalid', 400));
  }
  for (const revision of [0, -1, 1.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => service.delete(caller, { id: memory.id, revision })).toThrow(
      error('invalid', 400),
    );
  }
  // Simulate invalid values crossing an untyped transport boundary.
  const invalidScope = JSON.parse('"other"') as 'private';
  expect(() => service.create(caller, { text: 'Valid', scope: invalidScope })).toThrow(
    error('invalid', 400),
  );
  expect(() => service.search(caller, { scope: invalidScope })).toThrow(error('invalid', 400));
  expect(service.search(caller, { query: '  ' }).fallback).toBe(false);
  expect(service.search(caller).memories).toHaveLength(2);
});
