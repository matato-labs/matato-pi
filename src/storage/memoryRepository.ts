import type {
  MemoryRecord,
  MemoryRepository,
  MemorySearch,
  MemorySearchResult,
} from '../domain/memory/index.js';

import type { AppDatabase } from './database.js';

const stopwords = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'that',
  'the',
  'this',
  'to',
  'was',
  'with',
]);

function search(
  { sqlite }: AppDatabase,
  agentId: number,
  params: MemorySearch & { limit: number },
): MemorySearchResult {
  const query = params.query?.trim() ?? '';
  const terms = [
    ...new Set(
      query
        .normalize('NFC')
        .toLowerCase()
        .split(/\s+/)
        .filter((term) => term && !stopwords.has(term)),
    ),
  ];
  const visibility = `(scope = 'global' OR agent_id = ?)${params.scope ? ' AND scope = ?' : ''}`;
  const visibleValues: Array<string | number> = params.scope ? [agentId, params.scope] : [agentId];
  const score = terms.length
    ? terms
        .map(() => '(CASE WHEN instr(memory_fold(text), memory_fold(?)) > 0 THEN 1 ELSE 0 END)')
        .join(' + ')
    : '0';
  const ranked = `WITH visible AS (SELECT * FROM bot_memory WHERE ${visibility}), ranked AS (SELECT *, ${score} AS score FROM visible)`;
  const values: Array<string | number> = [...visibleValues, ...terms];

  const filter = query ? `WHERE score = ${terms.length} AND ${terms.length} > 0` : '';

  return sqlite.transaction(() => {
    const total = sqlite
      .prepare<Array<string | number>, { count: number }>(
        `SELECT count(*) AS count FROM bot_memory WHERE ${visibility}`,
      )
      .get(...visibleValues)!.count;
    const matched = query
      ? sqlite
          .prepare<Array<string | number>, { count: number }>(
            `${ranked} SELECT count(*) AS count FROM ranked ${filter}`,
          )
          .get(...values)!.count
      : total;
    const order = 'updated_at DESC, id ASC';
    const memories = sqlite
      .prepare<Array<string | number>, MemoryRecord>(`${ranked}
      SELECT id, agent_id, source_session_id, scope, text, revision, inserted_at, updated_at
      FROM ranked ${filter} ORDER BY ${order} LIMIT ?`)
      .all(...values, params.limit);

    return { memories, total, matched, fallback: false };
  })();
}

export function createMemoryRepository(database: AppDatabase): MemoryRepository {
  const { sqlite } = database;

  sqlite.function('memory_fold', { deterministic: true }, (value: string) =>
    value.normalize('NFC').toLowerCase(),
  );

  sqlite.function('memory_identity', { deterministic: true }, (value: string) =>
    value.normalize('NFC').trim(),
  );

  const getVisible = (agentId: number, id: string) =>
    sqlite
      .prepare<[string, number], MemoryRecord>(
        "SELECT * FROM bot_memory WHERE id = ? AND (scope = 'global' OR agent_id = ?)",
      )
      .get(id, agentId) ?? null;

  return {
    search: (agentId, params) => search(database, agentId, params),
    getVisible,

    findIdentical(agentId, scope, text) {
      return (
        sqlite
          .prepare<[string, number, string], MemoryRecord>(`SELECT * FROM bot_memory
            WHERE scope = ? AND (scope = 'global' OR agent_id = ?)
            AND memory_identity(text) = memory_identity(?) LIMIT 1`)
          .get(scope, agentId, text) ?? null
      );
    },

    insert(memory) {
      sqlite
        .prepare<MemoryRecord>(`INSERT INTO bot_memory
        (id, agent_id, source_session_id, scope, text, revision, inserted_at, updated_at)
        VALUES (@id, @agent_id, @source_session_id, @scope, @text, @revision, @inserted_at, @updated_at)`)
        .run(memory);

      return getVisible(memory.agent_id, memory.id)!;
    },

    update(agentId, { id, revision, text, updated_at }) {
      return (
        sqlite
          .prepare<[string, string, string, number, number], MemoryRecord>(`UPDATE bot_memory
        SET text = ?, updated_at = ?, revision = revision + 1
        WHERE id = ? AND agent_id = ? AND revision = ? RETURNING *`)
          .get(text, updated_at, id, agentId, revision) ?? null
      );
    },

    delete(agentId, id, revision) {
      return (
        sqlite
          .prepare('DELETE FROM bot_memory WHERE id = ? AND agent_id = ? AND revision = ?')
          .run(id, agentId, revision).changes === 1
      );
    },

    transaction: (operation) => sqlite.transaction(operation).immediate(),
  };
}
