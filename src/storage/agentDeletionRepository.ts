import type { TranscriptsPort } from '../domain/sessions/index.js';

import type { AppDatabase } from './database.js';
import { createDeletionFiles, type DeletionMedia } from './agentDeletionFiles.js';

const ownedSessions = 'SELECT id FROM remote_sessions WHERE agent_id = @id';
const ownedMessages = `WITH RECURSIVE owned(id) AS (
  SELECT id FROM bot_messages WHERE recipient_id = @id
    OR source_session_id IN (${ownedSessions}) OR session_id IN (${ownedSessions})
  UNION SELECT child.id FROM bot_messages child JOIN owned ON child.parent_id = owned.id
) SELECT id FROM owned`;
const ownedConnections = 'SELECT id FROM channel_connections WHERE agent_id = @id';
const ownedBindings = `SELECT id FROM channel_bindings WHERE connection_id IN (${ownedConnections})
  OR session_id IN (${ownedSessions})`;
const messageTurns = `source_key IN (SELECT 'bot-message:' || id FROM (${ownedMessages}))
  OR source_key IN (SELECT 'bot-result:' || id FROM (${ownedMessages}))`;
const ownedTurns = `SELECT id FROM session_turns WHERE session_id IN (${ownedSessions}) OR (${messageTurns})`;
const deliveryScope = `connection_id IN (${ownedConnections}) OR binding_id IN (${ownedBindings})
  OR source_key IN (SELECT 'turn:' || id FROM (${ownedTurns}))
  OR source_key IN (SELECT 'bot-result:' || id FROM (${ownedMessages}))`;
const eventScope = `connection_id IN (${ownedConnections}) OR binding_id IN (${ownedBindings})
  OR admission_session_id IN (${ownedSessions}) OR turn_id IN (${ownedTurns})`;

/** Remove only the bot's rows, in foreign-key order, with commit-time ownership checks. */
export function createAgentDeletionRepository(
  database: AppDatabase,
  transcripts: TranscriptsPort,
  media: DeletionMedia,
) {
  const { sqlite } = database;
  const files = createDeletionFiles(database, transcripts, media);

  return {
    recover: files.recover,
    affectedTurns(id: number): Array<{ id: string }> {
      return sqlite
        .prepare<{ id: number }, { id: string }>(
          `SELECT id FROM session_turns WHERE (${messageTurns}) AND session_id NOT IN (${ownedSessions})
         AND status IN ('queued','dispatching','running','waiting','uncertain')`,
        )
        .all({ id });
    },

    cancelChannelWork(id: number): { deliveryIds: Array<number>; eventIds: Array<number> } {
      const deliveryIds = sqlite
        .prepare<{ id: number }, { id: number }>(
          `SELECT id FROM channel_deliveries WHERE ${deliveryScope}`,
        )
        .all({ id })
        .map((row) => row.id);
      const eventIds = sqlite
        .prepare<{ id: number }, { id: number }>(
          `SELECT id FROM channel_events WHERE ${eventScope}`,
        )
        .all({ id })
        .map((row) => row.id);

      // Fence admissions on retained connections before any worker drain yields.
      sqlite
        .prepare(`UPDATE channel_bindings SET state = 'retired' WHERE id IN (${ownedBindings})`)
        .run({ id });
      sqlite
        .prepare(`UPDATE channel_deliveries SET state = 'cancelled', error = 'Bot deleted'
        WHERE (${deliveryScope}) AND state NOT IN ('sent','cancelled','failed')`)
        .run({ id });
      sqlite
        .prepare(`UPDATE channel_events SET state = 'cancelled', error = 'Bot deleted'
        WHERE (${eventScope}) AND state NOT IN ('completed','cancelled','failed')`)
        .run({ id });

      return { deliveryIds, eventIds };
    },

    remove(id: number): void {
      files.recover(id);
      const artifacts = sqlite
        .prepare<{ id: number }, { artifact: string }>(`
        SELECT DISTINCT owned.key AS artifact FROM channel_events event, json_each(event.media_artifacts) owned
        WHERE event.id IN (SELECT id FROM channel_events WHERE ${eventScope})
        AND NOT EXISTS (
          SELECT 1 FROM channel_events other, json_each(other.media_artifacts) kept
          WHERE other.id NOT IN (SELECT id FROM channel_events WHERE ${eventScope})
          AND kept.key = owned.key
        )`)
        .all({ id });

      try {
        files.stage(
          id,
          artifacts.map((item) => item.artifact),
        );
        sqlite.transaction(() => removeRows(database, id))();
      } catch (error) {
        files.recover(id);
        throw error;
      }

      files.recover(id);
    },
  };
}

function removeRows(database: AppDatabase, id: number): void {
  const { sqlite } = database;
  const run = (sql: string) => sqlite.prepare(sql).run({ id });

  run(`DELETE FROM channel_events WHERE ${eventScope}`);
  run(`DELETE FROM channel_deliveries WHERE ${deliveryScope}`);
  run(`DELETE FROM channel_bindings WHERE id IN (${ownedBindings})`);
  run(`DELETE FROM secrets WHERE key IN (
    SELECT secret_ref FROM channel_connections WHERE agent_id = @id
  ) AND NOT EXISTS (
    SELECT 1 FROM channel_connections WHERE secret_ref = secrets.key
    AND (agent_id IS NULL OR agent_id != @id)
  )`);
  run(`DELETE FROM channel_connections WHERE agent_id = @id`);
  run(`DELETE FROM automations WHERE agent_id = @id OR session_id IN (${ownedSessions})`);
  run(`DELETE FROM session_turns WHERE ${messageTurns}`);
  run(`DELETE FROM bot_messages WHERE id IN (${ownedMessages})`);
  run(`DELETE FROM remote_sessions WHERE agent_id = @id`);
  run('DELETE FROM agents WHERE id = @id');
}
