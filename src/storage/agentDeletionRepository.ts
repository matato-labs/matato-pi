import type { AppDatabase } from './database.ts';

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

/** Preserve durable history and files; only cancel work and tombstone its owner. */
export function createAgentDeletionRepository({ sqlite }: AppDatabase) {
  const run = (sql: string, id: number) => sqlite.prepare(sql).run({ id });

  return {
    affectedTurns(id: number): Array<{ id: string }> {
      return sqlite
        .prepare<{ id: number }, { id: string }>(
          `SELECT id FROM session_turns WHERE (${messageTurns}) AND session_id NOT IN (${ownedSessions})
         AND status IN ('queued','dispatching','running','waiting','uncertain')`,
        )
        .all({ id });
    },

    cancelChannelWork(id: number): { deliveryIds: Array<number>; eventIds: Array<number> } {
      return sqlite
        .transaction(() => {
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

          run(`UPDATE channel_connections SET enabled = 0 WHERE agent_id = @id`, id);
          run(`UPDATE channel_bindings SET state = 'retired' WHERE id IN (${ownedBindings})`, id);
          run(
            `UPDATE channel_deliveries SET state = 'cancelled', error = 'Bot deleted'
          WHERE (${deliveryScope}) AND state NOT IN ('sent','cancelled','failed')`,
            id,
          );
          // Mark even completed events so cleanup never removes their candidate files.
          run(
            `UPDATE channel_events SET error = 'Bot deleted', state = CASE
          WHEN state IN ('completed','cancelled','failed') THEN state ELSE 'cancelled' END
          WHERE ${eventScope}`,
            id,
          );

          return { deliveryIds, eventIds };
        })
        .immediate();
    },

    tombstone(id: number): void {
      sqlite
        .transaction(() => {
          run(
            `UPDATE automations SET enabled = 0 WHERE agent_id = @id OR session_id IN (${ownedSessions})`,
            id,
          );
          run('UPDATE webhooks SET enabled = 0 WHERE agent_id = @id', id);
          run(
            `UPDATE channel_connections SET enabled = 0, state = 'disconnected' WHERE agent_id = @id`,
            id,
          );
          run(
            `UPDATE session_turns SET status = 'cancelled', error = 'Bot deleted'
          WHERE id IN (${ownedTurns}) AND status IN ('queued','dispatching','running','waiting','uncertain')`,
            id,
          );
          run(
            `UPDATE bot_messages SET status = CASE WHEN status IN ('queued','running','waiting') THEN 'failed' ELSE status END,
          delivery_status = CASE WHEN delivery_status IN ('pending','sending') THEN 'disabled' ELSE delivery_status END
          WHERE id IN (${ownedMessages})`,
            id,
          );
          run(
            `UPDATE agents SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = @id AND deleted_at IS NULL`,
            id,
          );
        })
        .immediate();
    },
  };
}
