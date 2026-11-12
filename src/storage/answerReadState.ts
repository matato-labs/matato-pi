import type Database from 'better-sqlite3';

import { liveAgent, liveTurn } from './liveOwner.ts';

// Only visible assistant text counts as an answer, not tool calls or thinking-only results.
const unreadAnswer = `status='completed' AND result IS NOT NULL AND read_at IS NULL
  AND json_extract(result,'$.role')='assistant'
  AND EXISTS (
    SELECT 1 FROM json_each(result,'$.content') AS content
    WHERE (content.type='text' AND length(trim(content.value, char(9)||char(10)||char(13)||' '))>0)
      OR (content.type='object' AND json_extract(content.value,'$.type')='text'
        AND length(trim(json_extract(content.value,'$.text'), char(9)||char(10)||char(13)||' '))>0)
  )`;

/** Create scoped unread-answer queries and idempotent read updates. */
export function createAnswerReadState(sqlite: Database.Database) {
  return {
    /** Return eligible turn IDs in stable order for a synchronous snapshot. */
    unreadTurnIds(id: string): Array<string> {
      return sqlite
        .prepare<[string], { id: string }>(
          `SELECT id FROM session_turns WHERE session_id=? AND ${liveTurn('session_turns')} AND ${unreadAnswer} ORDER BY inserted_at,id`,
        )
        .all(id)
        .map((turn) => turn.id);
    },

    /** Aggregate user-facing conversations; isolated automation results are delivered there. */
    unreadAgentIds(): Array<number> {
      return sqlite
        .prepare<[], { agent_id: number }>(
          `SELECT DISTINCT agent_id FROM remote_sessions WHERE source <> 'automation' AND ${liveAgent('remote_sessions.agent_id')} AND id IN (SELECT session_id FROM session_turns WHERE ${liveTurn('session_turns')} AND ${unreadAnswer}) ORDER BY agent_id`,
        )
        .all()
        .map((session) => session.agent_id);
    },

    /** Never acknowledge a different session, a pending turn, or an unspecified answer. */
    markRead(id: string, turnIds: Array<string>): boolean {
      return sqlite
        .transaction(() => {
          const update = sqlite.prepare(
            `UPDATE session_turns SET read_at=? WHERE session_id=? AND id=? AND ${liveTurn('session_turns')} AND ${unreadAnswer}`,
          );
          const now = new Date().toISOString();
          let changed = false;

          for (const turnId of new Set(turnIds)) {
            if (update.run(now, id, turnId).changes > 0) changed = true;
          }

          return changed;
        })
        .immediate();
    },
  };
}
