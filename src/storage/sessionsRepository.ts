import type Database from 'better-sqlite3';
import { isDeepStrictEqual } from 'node:util';
import type {
  Session,
  SessionFilters,
  SessionPatch,
  SessionsRepository,
  Turn,
  TurnPatch,
  TurnStatus,
} from '../domain/sessions/index.js';

type SessionRow = Omit<Session, 'created_at'> & { inserted_at: string };
type TurnRow = Omit<Turn, 'input' | 'result' | 'response'> & {
  input: string;
  result: string | null;
  response: string | null;
};
const admitted: Array<TurnStatus> = ['dispatching', 'running', 'waiting', 'uncertain'];
const iso = (value: string): string => (value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
const nullableIso = (value: string | null): string | null => (value === null ? null : iso(value));
function sqlTime(value: string, microseconds = true): string {
  const text = value.replace('T', ' ').replace(/Z$/, '');
  if (!microseconds) return text.slice(0, 19);
  const [whole, fraction = ''] = text.split('.');
  return `${whole}.${fraction.padEnd(6, '0').slice(0, 6)}`;
}
function sessionValues(session: Session) {
  return {
    ...session,
    created_at: sqlTime(session.created_at, false),
    updated_at: sqlTime(session.updated_at, false),
    pinned_at: session.pinned_at && sqlTime(session.pinned_at),
    archived_at: session.archived_at && sqlTime(session.archived_at),
    last_activity_at: session.last_activity_at && sqlTime(session.last_activity_at),
  };
}
function sessionRecord(row: SessionRow): Session {
  const { inserted_at: created, ...fields } = row;
  return {
    ...fields,
    created_at: iso(created),
    updated_at: iso(row.updated_at),
    pinned_at: nullableIso(row.pinned_at),
    archived_at: nullableIso(row.archived_at),
    last_activity_at: nullableIso(row.last_activity_at),
  };
}
function turnRecord(row: TurnRow): Turn {
  return {
    ...row,
    input: JSON.parse(row.input) as Turn['input'],
    result: row.result ? (JSON.parse(row.result) as Turn['result']) : null,
    response: row.response ? (JSON.parse(row.response) as Turn['response']) : null,
    started_at: nullableIso(row.started_at),
    inserted_at: iso(row.inserted_at),
    updated_at: iso(row.updated_at),
  };
}

function pendingTurns(sqlite: Database.Database, sessionId?: string): Array<Turn> {
  const sql = "SELECT * FROM session_turns WHERE status IN ('queued','dispatching','running','waiting','uncertain')";
  const rows =
    sessionId === undefined
      ? sqlite.prepare<[], TurnRow>(`${sql} ORDER BY inserted_at, id`).all()
      : sqlite.prepare<[string], TurnRow>(`${sql} AND session_id=? ORDER BY inserted_at, id`).all(sessionId);
  return rows.map(turnRecord);
}
function queuedWebMessages(sqlite: Database.Database, sessionId: string): Array<string> {
  return sqlite
    .prepare<[string], { message: string }>(
      "SELECT json_extract(input,'$.message') AS message FROM session_turns WHERE session_id=? AND source_kind='web' AND status='queued' ORDER BY inserted_at,id",
    )
    .all(sessionId)
    .map((row) => row.message);
}
function createSessionRecords(sqlite: Database.Database) {
  const get = (id: string): Session | null => {
    const row = sqlite.prepare<[string], SessionRow>('SELECT * FROM remote_sessions WHERE id = ?').get(id);
    return row ? sessionRecord(row) : null;
  };
  const transaction = <T>(work: () => T): T => sqlite.transaction(work).immediate();
  const insert = (session: Session): Session => {
    sqlite
      .prepare(`INSERT INTO remote_sessions (id,name,session_file,pi_session_id,agent_id,source,status,pinned_at,archived_at,last_activity_at,inserted_at,updated_at)
      VALUES (@id,@name,@session_file,@pi_session_id,@agent_id,@source,@status,@pinned_at,@archived_at,@last_activity_at,@created_at,@updated_at)`)
      .run(sessionValues(session));
    return get(session.id)!;
  };
  const update = (id: string, patch: SessionPatch): Session => {
    const prior = get(id);
    if (!prior) throw new Error('Session not found');
    const value = { ...prior, ...patch, updated_at: new Date().toISOString() };
    sqlite
      .prepare(
        `UPDATE remote_sessions SET name=@name,session_file=@session_file,pi_session_id=@pi_session_id,agent_id=@agent_id,source=@source,status=@status,pinned_at=@pinned_at,archived_at=@archived_at,last_activity_at=@last_activity_at,updated_at=@updated_at WHERE id=@id`,
      )
      .run(sessionValues(value));
    return get(id)!;
  };
  return {
    get,
    insert,
    update,
    transaction,
    list(filters?: SessionFilters) {
      if (!filters)
        return sqlite
          .prepare<[], SessionRow>('SELECT * FROM remote_sessions ORDER BY updated_at DESC, id DESC')
          .all()
          .map(sessionRecord);
      const clauses = ['archived_at IS ' + (filters.archived ? 'NOT NULL' : 'NULL'), 'instr(lower(name), @search) > 0'];
      if (filters.agentId !== undefined) clauses.push('agent_id IS @agentId');
      const parameters = {
        search: filters.search?.trim().toLowerCase() ?? '',
        agentId: filters.agentId ?? null,
        limit: Math.min(100, Math.max(1, Math.trunc(filters.limit ?? 50))),
        offset: Math.max(0, Math.trunc(filters.offset ?? 0)),
      };
      return sqlite
        .prepare<typeof parameters, SessionRow>(
          `SELECT * FROM remote_sessions WHERE ${clauses.join(' AND ')} ORDER BY pinned_at IS NOT NULL DESC, pinned_at DESC, coalesce(last_activity_at,inserted_at) DESC, id DESC LIMIT @limit OFFSET @offset`,
        )
        .all(parameters)
        .map(sessionRecord);
    },
    register(session: Session) {
      return transaction(() => {
        const row = sqlite
          .prepare<[string | null], SessionRow>('SELECT * FROM remote_sessions WHERE session_file = ?')
          .get(session.session_file);
        if (!row) return insert(session);
        if (row.agent_id !== null) throw new Error('Agent session cannot be externally registered');
        return update(row.id, {
          name: session.name,
          pi_session_id: session.pi_session_id,
          source: 'extension',
          status: 'stopped',
        });
      });
    },
    assertDeletable(id: string) {
      if (!get(id)) throw new Error('Session not found');
      const reference = sqlite
        .prepare<[string], { id: number }>('SELECT id FROM automations WHERE session_id=?')
        .get(id);
      if (reference) throw new Error('Delete the automation before deleting its session');
    },
    delete(id: string) {
      if (!get(id)) throw new Error('Session not found');
      try {
        sqlite.prepare('DELETE FROM remote_sessions WHERE id = ?').run(id);
      } catch (error) {
        if (error instanceof Error && error.message.includes('FOREIGN KEY'))
          throw new Error('Delete the automation before deleting its session');
        throw error;
      }
    },
    markInterrupted() {
      sqlite
        .prepare(
          "UPDATE remote_sessions SET status='interrupted', updated_at=? WHERE status IN ('starting','working','waiting_for_input','retrying','compacting')",
        )
        .run(sqlTime(new Date().toISOString(), false));
    },
  };
}

export function createSessionsRepository(sqlite: Database.Database): SessionsRepository {
  const records = createSessionRecords(sqlite);
  const { transaction } = records;
  const getTurn = (id: string): Turn | null => {
    const row = sqlite.prepare<[string], TurnRow>('SELECT * FROM session_turns WHERE id = ?').get(id);
    return row ? turnRecord(row) : null;
  };
  const bySource = (key: string): Turn | null => {
    const row = sqlite.prepare<[string], TurnRow>('SELECT * FROM session_turns WHERE source_key = ?').get(key);
    return row ? turnRecord(row) : null;
  };
  return {
    ...records,
    getTurn,
    bySource,
    enqueue(turn) {
      return transaction(() => {
        sqlite
          .prepare(`INSERT INTO session_turns (id,session_id,source_key,source_kind,input,status,result,response,error,started_at,inserted_at,updated_at)
          VALUES (@id,@session_id,@source_key,@source_kind,@input,@status,NULL,NULL,NULL,NULL,@inserted_at,@updated_at) ON CONFLICT(source_key) DO NOTHING`)
          .run({
            ...turn,
            input: JSON.stringify(turn.input),
            inserted_at: sqlTime(turn.inserted_at),
            updated_at: sqlTime(turn.updated_at),
          });
        const existing = bySource(turn.source_key)!;
        if (
          existing.session_id !== turn.session_id ||
          existing.source_kind !== turn.source_kind ||
          !isDeepStrictEqual(existing.input, turn.input)
        )
          throw new Error('Turn source key already used for different input');
        return existing;
      });
    },
    turns(sessionId) {
      const rows =
        sessionId === undefined
          ? sqlite.prepare<[], TurnRow>('SELECT * FROM session_turns ORDER BY inserted_at, id').all()
          : sqlite
              .prepare<[string], TurnRow>('SELECT * FROM session_turns WHERE session_id=? ORDER BY inserted_at, id')
              .all(sessionId);
      return rows.map(turnRecord);
    },
    pendingTurns: (sessionId) => pendingTurns(sqlite, sessionId),
    queuedWebMessages: (sessionId) => queuedWebMessages(sqlite, sessionId),
    claim(id) {
      try {
        return transaction(() => {
          const turn = getTurn(id);
          if (!turn || turn.status !== 'queued') return null;
          const busy = sqlite
            .prepare<[string], { id: string }>(
              "SELECT id FROM session_turns WHERE session_id=? AND status IN ('dispatching','running','waiting','uncertain') LIMIT 1",
            )
            .get(turn.session_id);
          if (busy) return null;
          sqlite
            .prepare("UPDATE session_turns SET status='dispatching', updated_at=? WHERE id=? AND status='queued'")
            .run(sqlTime(new Date().toISOString()), id);
          return getTurn(id);
        });
      } catch (error) {
        if (error instanceof Error && error.message === 'database is locked') return null;
        throw error;
      }
    },
    changeTurn(id: string, patch: TurnPatch, expected: Array<TurnStatus> = admitted) {
      return transaction(() => {
        const turn = getTurn(id);
        if (!turn || !expected.includes(turn.status)) return turn;
        const next = { ...turn, ...patch, updated_at: new Date().toISOString() };
        sqlite
          .prepare(
            `UPDATE session_turns SET status=@status,result=@result,response=@response,error=@error,started_at=@started_at,updated_at=@updated_at WHERE id=@id`,
          )
          .run({
            ...next,
            result: next.result === null ? null : JSON.stringify(next.result),
            response: next.response === null ? null : JSON.stringify(next.response),
            started_at: next.started_at && sqlTime(next.started_at),
            updated_at: sqlTime(next.updated_at),
          });
        return getTurn(id);
      });
    },
  };
}
