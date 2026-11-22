import type Database from 'better-sqlite3';

import { isDeepStrictEqual } from 'node:util';

import type {
  Session,
  SessionFilters,
  SessionPatch,
  SessionRecord,
  SessionsRepository,
  Turn,
  TurnPatch,
  TurnStatus,
} from '../domain/sessions/index.ts';

import { liveAgent, liveTurn } from './liveOwner.ts';

import { createAnswerReadState } from './answerReadState.ts';

type SessionRow = Omit<Session, 'created_at'> & { inserted_at: string };

type TurnRow = Omit<Turn, 'input' | 'result' | 'response'> & {
  input: string;
  result: string | null;
  response: string | null;
};

const admitted: Array<TurnStatus> = ['dispatching', 'running', 'waiting', 'uncertain'];

function sessionRecord(row: SessionRow, unreadTurnIds: Array<string>): SessionRecord {
  const { inserted_at: created, ...fields } = row;

  return { ...fields, created_at: created, unread_turn_ids: unreadTurnIds };
}

function turnRecord(row: TurnRow): Turn {
  return {
    ...row,
    input: JSON.parse(row.input) as Turn['input'],
    result: row.result ? (JSON.parse(row.result) as Turn['result']) : null,
    response: row.response ? (JSON.parse(row.response) as Turn['response']) : null,
  };
}

function pendingTurns(sqlite: Database.Database, sessionId?: string): Array<Turn> {
  const sql = `SELECT * FROM session_turns WHERE ${liveTurn('session_turns')} AND status IN ('queued','dispatching','running','waiting','uncertain')`;
  const rows =
    sessionId === undefined
      ? sqlite.prepare<[], TurnRow>(`${sql} ORDER BY inserted_at, id`).all()
      : sqlite
          .prepare<[string], TurnRow>(`${sql} AND session_id=? ORDER BY inserted_at, id`)
          .all(sessionId);

  return rows.map(turnRecord);
}

function queuedWebTurns(
  sqlite: Database.Database,
  sessionId: string,
): ReturnType<SessionsRepository['queuedWebTurns']> {
  return sqlite
    .prepare<[string], { id: string; message: string; imageCount: number | null }>(
      `SELECT id,json_extract(input,'$.message') AS message,json_array_length(input,'$.images') AS imageCount FROM session_turns WHERE session_id=? AND ${liveTurn('session_turns')} AND source_kind='web' AND status='queued' ORDER BY inserted_at,id`,
    )
    .all(sessionId)
    .map(({ id, message, imageCount }) => ({
      id,
      message,
      ...(imageCount && { hasImages: true }),
    }));
}

function sessionQueries(sqlite: Database.Database) {
  const readState = createAnswerReadState(sqlite);
  const record = (row: SessionRow) => sessionRecord(row, readState.unreadTurnIds(row.id));

  /**
   * Finds a session by ID.
   * @param id - Session ID.
   * @returns The session, or null when absent.
   */
  const get = (id: string): SessionRecord | null => {
    const row = sqlite
      .prepare<[string], SessionRow>(
        `SELECT * FROM remote_sessions WHERE id = ? AND ${liveAgent('remote_sessions.agent_id')}`,
      )
      .get(id);

    return row ? record(row) : null;
  };

  return {
    get,

    /**
     * Lists sessions, optionally applying archive, search, agent, and pagination filters.
     * @param filters - Filters; omission lists all sessions by modification time.
     * @returns Matching sessions, with filtered results ordered by pin and activity.
     */
    list(filters?: SessionFilters) {
      if (!filters)
        return sqlite
          .prepare<[], SessionRow>(
            `SELECT * FROM remote_sessions WHERE ${liveAgent('remote_sessions.agent_id')} ORDER BY updated_at DESC, id DESC`,
          )
          .all()
          .map(record);

      const clauses = [
        liveAgent('remote_sessions.agent_id'),
        'archived_at IS ' + (filters.archived ? 'NOT NULL' : 'NULL'),
        'instr(lower(name), @search) > 0',
      ];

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
        .map(record);
    },

    /**
     * Finds the standing session owned by an agent.
     * @param agentId - Owning agent ID.
     * @returns The session, or null when absent.
     */
    forAgent(agentId: number) {
      const row = sqlite
        .prepare<[number], SessionRow>(
          `SELECT * FROM remote_sessions WHERE agent_id = ? AND source NOT IN ('automation','history') AND ${liveAgent('remote_sessions.agent_id')}`,
        )
        .get(agentId);

      return row ? record(row) : null;
    },

    /**
     * Finds the session linked to a transcript path.
     * @param path - Exact stored transcript path.
     * @returns The session, or null when absent.
     */
    byTranscript(path: string) {
      const row = sqlite
        .prepare<[string], SessionRow>(
          `SELECT * FROM remote_sessions WHERE session_file = ? AND ${liveAgent('remote_sessions.agent_id')}`,
        )
        .get(path);

      return row ? record(row) : null;
    },

    unreadAgentIds: readState.unreadAgentIds,
    markRead: readState.markRead,
  };
}

function sessionMutations(sqlite: Database.Database, get: SessionsRepository['get']) {
  return {
    /**
     * Inserts a session record using its supplied timestamps.
     * @param session - Complete session record.
     * @returns The stored session.
     * @throws If SQLite rejects the insert, including duplicate IDs or agent ownership.
     */
    insert(session: Session): Session {
      if (
        !sqlite
          .prepare(`SELECT 1 FROM agents WHERE id = ? AND deleted_at IS NULL`)
          .get(session.agent_id)
      )
        throw new Error('Agent not found');

      sqlite
        .prepare(
          `INSERT INTO remote_sessions (id,name,session_file,pi_session_id,agent_id,source,status,pinned_at,archived_at,last_activity_at,inserted_at,updated_at)
      VALUES (@id,@name,@session_file,@pi_session_id,@agent_id,@source,@status,@pinned_at,@archived_at,@last_activity_at,@created_at,@updated_at)`,
        )
        .run(session);

      return get(session.id)!;
    },

    /**
     * Merges session fields and refreshes the modification timestamp.
     * @param id - Session ID.
     * @param patch - Session fields to change.
     * @returns The stored session.
     * @throws If the session is absent or SQLite rejects the update.
     */
    update(id: string, patch: SessionPatch): Session {
      const prior = get(id);

      if (!prior) throw new Error('Session not found');

      const value = { ...prior, ...patch, updated_at: new Date().toISOString() };

      if (
        !sqlite
          .prepare('SELECT 1 FROM agents WHERE id = ? AND deleted_at IS NULL')
          .get(value.agent_id)
      )
        throw new Error('Agent not found');

      sqlite
        .prepare(
          `UPDATE remote_sessions SET name=@name,session_file=@session_file,pi_session_id=@pi_session_id,agent_id=@agent_id,source=@source,status=@status,pinned_at=@pinned_at,archived_at=@archived_at,last_activity_at=@last_activity_at,updated_at=@updated_at WHERE id=@id`,
        )
        .run(value);

      return get(id)!;
    },

    /**
     * Marks active session statuses interrupted after a restart.
     * @returns Nothing; inactive session statuses remain unchanged.
     */
    markInterrupted() {
      sqlite
        .prepare(
          "UPDATE remote_sessions SET status='interrupted', updated_at=? WHERE status IN ('starting','working','waiting_for_input','retrying','compacting')",
        )
        .run(new Date().toISOString());
    },
  };
}

function createSessionRecords(sqlite: Database.Database) {
  const queries = sessionQueries(sqlite);

  /**
   * Rejects deletion of bot-owned sessions to preserve their history.
   * @param id - Session ID to check.
   * @returns Never returns normally.
   * @throws Always: either the session is missing or bot sessions cannot be deleted.
   */
  const rejectDeletion = (id: string): never => {
    if (!queries.get(id)) throw new Error('Session not found');

    throw new Error('Bot sessions cannot be deleted; archive the bot instead');
  };

  return {
    ...queries,
    ...sessionMutations(sqlite, queries.get),

    /**
     * Runs synchronous work in an immediate SQLite transaction.
     * @param work - Work to commit together or roll back on failure.
     * @returns The work's result.
     * @throws If work or the transaction fails.
     */
    transaction: <T>(work: () => T): T => sqlite.transaction(work).immediate(),

    /**
     * Rejects deletion while distinguishing absent sessions.
     * @param id - Session ID.
     * @returns Never returns normally.
     * @throws Always; bot-owned sessions must be archived through their bot.
     */
    assertDeletable: rejectDeletion,

    /**
     * Rejects deletion without changing session or transcript data.
     * @param id - Session ID.
     * @returns Never returns normally.
     * @throws Always; bot-owned sessions must be archived through their bot.
     */
    delete: rejectDeletion,
  };
}

function turnQueries(sqlite: Database.Database) {
  /**
   * Finds a turn by ID and decodes its JSON fields.
   * @param id - Turn ID.
   * @returns The turn, or null when absent.
   * @throws If SQLite reads or stored JSON decoding fail.
   */
  const getTurn = (id: string): Turn | null => {
    const row = sqlite
      .prepare<[string], TurnRow>(
        `SELECT * FROM session_turns WHERE id = ? AND ${liveTurn('session_turns')}`,
      )
      .get(id);

    return row ? turnRecord(row) : null;
  };

  /**
   * Finds the turn associated with an idempotency source key.
   * @param key - Unique source key.
   * @returns The turn, or null when absent.
   * @throws If SQLite reads or stored JSON decoding fail.
   */
  const bySource = (key: string): Turn | null => {
    const row = sqlite
      .prepare<[string], TurnRow>(
        `SELECT * FROM session_turns WHERE source_key = ? AND ${liveTurn('session_turns')}`,
      )
      .get(key);

    return row ? turnRecord(row) : null;
  };

  return {
    getTurn,
    bySource,

    /**
     * Lists turns in insertion timestamp and ID order.
     * @param sessionId - Session ID; omit to include every session.
     * @returns Matching turns with decoded JSON fields.
     * @throws If SQLite reads or stored JSON decoding fail.
     */
    turns(sessionId?: string) {
      const rows =
        sessionId === undefined
          ? sqlite
              .prepare<[], TurnRow>(
                `SELECT * FROM session_turns WHERE ${liveTurn('session_turns')} ORDER BY inserted_at, id`,
              )
              .all()
          : sqlite
              .prepare<[string], TurnRow>(
                `SELECT * FROM session_turns WHERE session_id=? AND ${liveTurn('session_turns')} ORDER BY inserted_at, id`,
              )
              .all(sessionId);

      return rows.map(turnRecord);
    },

    /**
     * Lists queued and admitted turns in insertion timestamp and ID order.
     * @param sessionId - Session ID; omit to include every session.
     * @returns Turns that have not reached a terminal status.
     */
    pendingTurns: (sessionId?: string) => pendingTurns(sqlite, sessionId),

    /**
     * Lists text from queued web turns in insertion timestamp and ID order.
     * @param sessionId - Session whose queue to read.
     * @returns Queued web message strings.
     */
    queuedWebMessages: (sessionId: string) =>
      queuedWebTurns(sqlite, sessionId).map((turn) => turn.message),

    /** Read queued web IDs and messages in insertion timestamp and ID order. */
    queuedWebTurns: (sessionId: string) => queuedWebTurns(sqlite, sessionId),
  };
}

function enqueueOperation(
  sqlite: Database.Database,
  transaction: SessionsRepository['transaction'],
  bySource: SessionsRepository['bySource'],
) {
  /**
   * Inserts a turn atomically or reuses the matching idempotent source record.
   * @param turn - New turn with a unique source key and serializable input.
   * @returns The inserted turn or the existing turn for identical source input.
   * @throws If the source key has different ownership, kind, or input, or storage fails.
   */
  return (turn: Parameters<SessionsRepository['enqueue']>[0]) => {
    return transaction(() => {
      if (
        !sqlite
          .prepare(
            `SELECT 1 FROM remote_sessions WHERE id = ? AND ${liveAgent('remote_sessions.agent_id')}`,
          )
          .get(turn.session_id)
      )
        throw new Error('Session not found');

      sqlite
        .prepare(
          `INSERT INTO session_turns (id,session_id,source_key,source_kind,input,status,result,response,error,started_at,inserted_at,updated_at)
          VALUES (@id,@session_id,@source_key,@source_kind,@input,@status,NULL,NULL,NULL,NULL,@inserted_at,@updated_at) ON CONFLICT(source_key) DO NOTHING`,
        )
        .run({
          ...turn,
          input: JSON.stringify(turn.input),
        });

      const existing = bySource(turn.source_key);

      // Retained source keys must not return or requeue hidden work.
      if (!existing) throw new Error('Turn source is not visible');

      if (
        existing.session_id !== turn.session_id ||
        existing.source_kind !== turn.source_kind ||
        !isDeepStrictEqual(existing.input, turn.input)
      )
        throw new Error('Turn source key already used for different input');

      return existing;
    });
  };
}

function turnMutations(
  sqlite: Database.Database,
  transaction: SessionsRepository['transaction'],
  getTurn: SessionsRepository['getTurn'],
) {
  return {
    /**
     * Claims a queued turn only when its session has no admitted turn.
     * @param id - Turn ID to claim.
     * @returns The dispatching turn, or null if absent, ineligible, busy, or locked.
     * @throws If storage fails for reasons other than a database lock.
     */
    claim(id: string) {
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
            .prepare(
              "UPDATE session_turns SET status='dispatching', updated_at=? WHERE id=? AND status='queued'",
            )
            .run(new Date().toISOString(), id);

          return getTurn(id);
        });
      } catch (error) {
        if (error instanceof Error && error.message === 'database is locked') return null;

        throw error;
      }
    },

    /**
     * Updates a turn atomically only when its current status is expected.
     * @param id - Turn ID.
     * @param patch - Turn fields to change.
     * @param expected - Allowed prior statuses; defaults to admitted statuses.
     * @returns The stored turn, unchanged on a status mismatch, or null when absent.
     * @throws If serialization or storage operations fail.
     */
    changeTurn(id: string, patch: TurnPatch, expected: Array<TurnStatus> = admitted) {
      return transaction(() => {
        const turn = getTurn(id);

        if (!turn || !expected.includes(turn.status)) return turn;

        const next = {
          ...turn,
          ...patch,
          updated_at: new Date().toISOString(),
        };

        sqlite
          .prepare(
            `UPDATE session_turns SET status=@status,result=@result,response=@response,error=@error,started_at=@started_at,updated_at=@updated_at WHERE id=@id`,
          )
          .run({
            ...next,
            result: next.result === null ? null : JSON.stringify(next.result),
            response: next.response === null ? null : JSON.stringify(next.response),
          });

        return getTurn(id);
      });
    },
  };
}

/**
 * Creates session records and durable turn queue operations on one SQLite connection.
 * @param sqlite - Open SQLite connection with the application migrations applied.
 * @returns Session and turn persistence operations with immediate transaction support.
 */
export function createSessionsRepository(sqlite: Database.Database): SessionsRepository {
  const records = createSessionRecords(sqlite);
  const queries = turnQueries(sqlite);

  return {
    ...records,
    ...queries,

    /**
     * Inserts a turn or reuses an identical turn with the same source key atomically.
     * @param turn - New turn with a unique source key and serializable input.
     * @returns The inserted or matching existing turn.
     * @throws If the source key is reused with different input or ownership, or storage fails.
     */
    enqueue: enqueueOperation(sqlite, records.transaction, queries.bySource),

    ...turnMutations(sqlite, records.transaction, queries.getTurn),
  };
}
