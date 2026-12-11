import { isDeepStrictEqual } from 'node:util';

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  sql,
  type SQL,
} from 'drizzle-orm';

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

import { createAnswerReadState } from './answerReadState.ts';
import { type AppDatabase, sqlTimestamp } from './database.ts';
import { liveAgent, liveTurn } from './liveOwner.ts';
import { agents, remoteSessions, sessionTurns } from './schema.ts';

const admitted: Array<TurnStatus> = ['dispatching', 'running', 'waiting', 'uncertain'];

function turnRecord(row: typeof sessionTurns.$inferSelect): Turn {
  return {
    ...row,
    status: row.status as TurnStatus,
    input: JSON.parse(row.input) as Turn['input'],
    result: row.result ? (JSON.parse(row.result) as Turn['result']) : null,
    response: row.response ? (JSON.parse(row.response) as Turn['response']) : null,
  };
}

function sessionQueries(db: AppDatabase['db']) {
  const sessions = remoteSessions;
  const visible = liveAgent(db, sessions.agent_id);
  const readState = createAnswerReadState(db);

  const record = ({
    inserted_at,
    status,
    ...row
  }: typeof sessions.$inferSelect): SessionRecord => ({
    ...row,
    status: status as Session['status'],
    created_at: inserted_at,
    unread_turn_ids: readState.unreadTurnIds(row.id),
  });

  const find = (condition: SQL | undefined): SessionRecord | null => {
    const row = db.select().from(sessions).where(and(visible, condition)).get();

    return row ? record(row) : null;
  };

  return {
    get: (id: string) => find(eq(sessions.id, id)),

    list(filters?: SessionFilters) {
      const query = db.select().from(sessions);

      if (!filters)
        return query
          .where(visible)
          .orderBy(desc(sessions.updated_at), desc(sessions.id))
          .all()
          .map(record);

      const search = filters.search?.trim().toLowerCase() ?? '';
      const limit = Math.min(100, Math.max(1, Math.trunc(filters.limit ?? 50)));
      const offset = Math.max(0, Math.trunc(filters.offset ?? 0));

      return query
        .where(
          and(
            visible,
            filters.archived ? isNotNull(sessions.archived_at) : isNull(sessions.archived_at),
            sql`instr(lower(${sessions.name}), ${search}) > 0`,
            filters.agentId === undefined
              ? undefined
              : sql`${sessions.agent_id} IS ${filters.agentId}`,
          ),
        )
        .orderBy(
          desc(isNotNull(sessions.pinned_at)),
          desc(sessions.pinned_at),
          desc(sql`coalesce(${sessions.last_activity_at}, ${sessions.inserted_at})`),
          desc(sessions.id),
        )
        .limit(sql.placeholder('limit'))
        .offset(sql.placeholder('offset'))
        .prepare()
        .all({ limit, offset })
        .map(record);
    },

    forAgent: (agentId: number) =>
      find(
        and(eq(sessions.agent_id, agentId), notInArray(sessions.source, ['automation', 'history'])),
      ),

    byTranscript: (path: string) => find(eq(sessions.session_file, path)),
    unreadAgentIds: readState.unreadAgentIds,
    markRead: readState.markRead,
  };
}

function sessionMutations(db: AppDatabase['db'], get: SessionsRepository['get']) {
  const assertAgent = (id: number) => {
    if (
      !db
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.id, id), isNull(agents.deleted_at)))
        .get()
    )
      throw new Error('Agent not found');
  };

  return {
    insert({ created_at, ...session }: Session): Session {
      assertAgent(session.agent_id);
      db.insert(remoteSessions)
        .values({ ...session, source: session.source ?? sql`NULL`, inserted_at: created_at })
        .run();

      return get(session.id)!;
    },

    update(id: string, patch: SessionPatch): Session {
      const prior = get(id);

      if (!prior) throw new Error('Session not found');

      const {
        name,
        session_file,
        pi_session_id,
        agent_id,
        source,
        status,
        pinned_at,
        archived_at,
        last_activity_at,
      } = { ...prior, ...patch };
      const updated_at = sqlTimestamp();

      assertAgent(agent_id);
      db.update(remoteSessions)
        .set({
          name: name ?? sql`NULL`,
          session_file: session_file ?? null,
          pi_session_id: pi_session_id ?? null,
          agent_id,
          source: source ?? sql`NULL`,
          status: status ?? sql`NULL`,
          pinned_at: pinned_at ?? null,
          archived_at: archived_at ?? null,
          last_activity_at: last_activity_at ?? null,
          updated_at,
        })
        .where(eq(remoteSessions.id, id))
        .run();

      return get(id)!;
    },

    markInterrupted() {
      db.update(remoteSessions)
        .set({ status: 'interrupted', updated_at: sqlTimestamp() })
        .where(
          inArray(remoteSessions.status, [
            'starting',
            'working',
            'waiting_for_input',
            'retrying',
            'compacting',
          ]),
        )
        .run();
    },
  };
}

function createSessionRecords(db: AppDatabase['db']) {
  const queries = sessionQueries(db);

  const rejectDeletion = (id: string): never => {
    if (!queries.get(id)) throw new Error('Session not found');

    throw new Error('Bot sessions cannot be deleted; archive the bot instead');
  };

  return {
    ...queries,
    ...sessionMutations(db, queries.get),
    // Repository calls in work use the same physical connection as the transaction.
    transaction: <T>(work: () => T): T => db.transaction(() => work(), { behavior: 'immediate' }),
    assertDeletable: rejectDeletion,
    delete: rejectDeletion,
  };
}

function turnQueries(db: AppDatabase['db']) {
  const turns = sessionTurns;
  const visible = liveTurn(db, turns);
  const order = [asc(turns.inserted_at), asc(turns.id)];

  const find = (condition: SQL): Turn | null => {
    const row = db.select().from(turns).where(and(visible, condition)).get();

    return row ? turnRecord(row) : null;
  };

  const list = (sessionId?: string, statuses?: Array<TurnStatus>) =>
    db
      .select()
      .from(turns)
      .where(
        and(
          visible,
          sessionId === undefined ? undefined : eq(turns.session_id, sessionId),
          statuses && inArray(turns.status, statuses),
        ),
      )
      .orderBy(...order)
      .all()
      .map(turnRecord);

  const queuedWebTurns = (sessionId: string): ReturnType<SessionsRepository['queuedWebTurns']> =>
    db
      .select({
        id: turns.id,
        message: sql<string>`json_extract(${turns.input}, '$.message')`,
        imageCount: sql<number | null>`json_array_length(${turns.input}, '$.images')`,
      })
      .from(turns)
      .where(
        and(
          eq(turns.session_id, sessionId),
          visible,
          eq(turns.source_kind, 'web'),
          eq(turns.status, 'queued'),
        ),
      )
      .orderBy(...order)
      .all()
      .map(({ id, message, imageCount }) => ({
        id,
        message,
        ...(imageCount && { hasImages: true }),
      }));

  return {
    getTurn: (id: string) => find(eq(turns.id, id)),
    bySource: (key: string) => find(eq(turns.source_key, key)),
    uncertainAdmission: (id: string) =>
      db
        .select({ id: turns.id, error: turns.error })
        .from(turns)
        .where(and(visible, eq(turns.session_id, id), eq(turns.status, 'uncertain')))
        .get(),
    turns: (sessionId?: string) => list(sessionId),
    pendingTurns: (sessionId?: string) => list(sessionId, ['queued', ...admitted]),
    queuedWebMessages: (sessionId: string) => queuedWebTurns(sessionId).map((turn) => turn.message),
    queuedWebTurns,
  };
}

function enqueueOperation(
  db: AppDatabase['db'],
  transaction: SessionsRepository['transaction'],
  bySource: SessionsRepository['bySource'],
) {
  return (turn: Parameters<SessionsRepository['enqueue']>[0]) =>
    transaction(() => {
      const session = db
        .select({ id: remoteSessions.id })
        .from(remoteSessions)
        .where(and(eq(remoteSessions.id, turn.session_id), liveAgent(db, remoteSessions.agent_id)))
        .get();

      if (!session) throw new Error('Session not found');

      db.insert(sessionTurns)
        .values({
          id: turn.id,
          session_id: turn.session_id,
          source_key: turn.source_key,
          source_kind: turn.source_kind,
          input: JSON.stringify(turn.input),
          status: turn.status,
          inserted_at: turn.inserted_at,
          updated_at: turn.updated_at,
        })
        .onConflictDoNothing({ target: sessionTurns.source_key })
        .run();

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
}

function turnMutations(
  db: AppDatabase['db'],
  transaction: SessionsRepository['transaction'],
  getTurn: SessionsRepository['getTurn'],
) {
  const turns = sessionTurns;

  return {
    claim(id: string) {
      try {
        return transaction(() => {
          const turn = getTurn(id);

          if (!turn || turn.status !== 'queued') return null;

          const busy = db
            .select({ id: turns.id })
            .from(turns)
            .where(and(eq(turns.session_id, turn.session_id), inArray(turns.status, admitted)))
            .limit(1)
            .get();

          if (busy) return null;

          db.update(turns)
            .set({ status: 'dispatching', updated_at: sqlTimestamp() })
            .where(and(eq(turns.id, id), eq(turns.status, 'queued')))
            .run();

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

        const { status, result, response, error, started_at } = { ...turn, ...patch };
        const updated_at = sqlTimestamp();

        db.update(turns)
          .set({
            status: status ?? sql`NULL`,
            result: result === null ? null : (JSON.stringify(result) ?? null),
            response: response === null ? null : (JSON.stringify(response) ?? null),
            error: error ?? null,
            started_at: started_at ?? null,
            updated_at,
          })
          .where(eq(turns.id, id))
          .run();

        return getTurn(id);
      });
    },
  };
}

/** Creates session records and durable turn queue operations on one SQLite connection. */
export function createSessionsRepository(db: AppDatabase['db']): SessionsRepository {
  const records = createSessionRecords(db);
  const queries = turnQueries(db);

  return {
    ...records,
    ...queries,
    enqueue: enqueueOperation(db, records.transaction, queries.bySource),
    ...turnMutations(db, records.transaction, queries.getTurn),
  };
}
