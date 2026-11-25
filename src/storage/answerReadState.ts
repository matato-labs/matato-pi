import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';

import { type AppDatabase, sqlTimestamp } from './database.ts';
import { liveAgent, liveTurn } from './liveOwner.ts';
import { remoteSessions, sessionTurns } from './schema.ts';

const turns = sessionTurns;
const sessions = remoteSessions;

// Only visible assistant text counts as an answer, not tool calls or thinking-only results.
const unreadAnswer = and(
  eq(turns.status, 'completed'),
  isNotNull(turns.result),
  isNull(turns.read_at),
  sql`json_extract(${turns.result}, '$.role') = 'assistant'
    AND EXISTS (
      SELECT 1 FROM json_each(${turns.result}, '$.content') AS content
      WHERE (content.type='text' AND length(trim(content.value, char(9)||char(10)||char(13)||' '))>0)
        OR (content.type='object' AND json_extract(content.value,'$.type')='text'
          AND length(trim(json_extract(content.value,'$.text'), char(9)||char(10)||char(13)||' '))>0)
    )`,
);

/** Create scoped unread-answer queries and idempotent read updates. */
export function createAnswerReadState(db: AppDatabase['db']) {
  const eligible = and(liveTurn(db, turns), unreadAnswer);

  return {
    /** Return eligible turn IDs in stable order for a synchronous snapshot. */
    unreadTurnIds(id: string): Array<string> {
      return db
        .select({ id: turns.id })
        .from(turns)
        .where(and(eq(turns.session_id, id), eligible))
        .orderBy(asc(turns.inserted_at), asc(turns.id))
        .all()
        .map((turn) => turn.id);
    },

    /** Aggregate user-facing conversations; isolated automation results are delivered there. */
    unreadAgentIds(): Array<number> {
      const unreadSessions = db.select({ id: turns.session_id }).from(turns).where(eligible);

      return db
        .selectDistinct({ agent_id: sessions.agent_id })
        .from(sessions)
        .where(
          and(
            ne(sessions.source, 'automation'),
            liveAgent(db, sessions.agent_id),
            inArray(sessions.id, unreadSessions),
          ),
        )
        .orderBy(asc(sessions.agent_id))
        .all()
        .map((session) => session.agent_id);
    },

    /** Never acknowledge a different session, a pending turn, or an unspecified answer. */
    markRead(id: string, turnIds: Array<string>): boolean {
      return db.transaction(
        () => {
          const now = sqlTimestamp();
          const update = db
            .update(turns)
            .set({ read_at: now })
            .where(and(eq(turns.session_id, id), eq(turns.id, sql.placeholder('turnId')), eligible))
            .prepare();
          let changed = false;

          for (const turnId of new Set(turnIds)) {
            if (update.run({ turnId }).changes > 0) changed = true;
          }

          return changed;
        },
        { behavior: 'immediate' },
      );
    },
  };
}
