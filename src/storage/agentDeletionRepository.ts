import { and, eq, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';

import type { AppDatabase } from './database.ts';
import {
  agents,
  automations,
  botMessages,
  channelBindings,
  channelConnections,
  channelDeliveries,
  channelEvents,
  remoteSessions,
  sessionTurns,
  webhooks,
} from './schema.ts';

const activeTurns = ['queued', 'dispatching', 'running', 'waiting', 'uncertain'];

function ownership(db: AppDatabase['db'], id: number) {
  const sessions = db
    .select({ id: remoteSessions.id })
    .from(remoteSessions)
    .where(eq(remoteSessions.agent_id, id));
  const messages = sql`WITH RECURSIVE owned(id) AS (
    SELECT ${botMessages.id} FROM ${botMessages}
    WHERE ${botMessages.recipient_id} = ${id} OR ${inArray(botMessages.source_session_id, sessions)}
      OR ${inArray(botMessages.session_id, sessions)}
    UNION SELECT child.id FROM bot_messages child JOIN owned ON child.parent_id = owned.id
  ) SELECT id FROM owned`;
  const connections = db
    .select({ id: channelConnections.id })
    .from(channelConnections)
    .where(eq(channelConnections.agent_id, id));
  const bindings = db
    .select({ id: channelBindings.id })
    .from(channelBindings)
    .where(
      or(
        inArray(channelBindings.connection_id, connections),
        inArray(channelBindings.session_id, sessions),
      ),
    );
  const messageTurns = or(
    inArray(sessionTurns.source_key, sql`(SELECT 'bot-message:' || id FROM (${messages}))`),
    inArray(sessionTurns.source_key, sql`(SELECT 'bot-result:' || id FROM (${messages}))`),
  );
  const turns = db
    .select({ id: sessionTurns.id })
    .from(sessionTurns)
    .where(or(inArray(sessionTurns.session_id, sessions), messageTurns));

  return { sessions, messages, connections, bindings, messageTurns, turns };
}

/** Preserve durable history and files; only cancel work and tombstone its owner. */
export function createAgentDeletionRepository({ db }: AppDatabase) {
  return {
    affectedTurns(id: number): Array<{ id: string }> {
      const { sessions, messageTurns } = ownership(db, id);

      return db
        .select({ id: sessionTurns.id })
        .from(sessionTurns)
        .where(
          and(
            messageTurns,
            notInArray(sessionTurns.session_id, sessions),
            inArray(sessionTurns.status, activeTurns),
          ),
        )
        .all();
    },

    cancelChannelWork(id: number): { deliveryIds: Array<number>; eventIds: Array<number> } {
      const { bindings, connections, messages, sessions, turns } = ownership(db, id);
      const deliveryScope = or(
        inArray(channelDeliveries.connection_id, connections),
        inArray(channelDeliveries.binding_id, bindings),
        inArray(channelDeliveries.source_key, sql`(SELECT 'turn:' || id FROM ${turns})`),
        inArray(channelDeliveries.source_key, sql`(SELECT 'bot-result:' || id FROM (${messages}))`),
      );
      const eventScope = or(
        inArray(channelEvents.connection_id, connections),
        inArray(channelEvents.binding_id, bindings),
        inArray(channelEvents.admission_session_id, sessions),
        inArray(channelEvents.turn_id, turns),
      );

      return db.transaction(
        (tx) => {
          const deliveryIds = tx
            .select({ id: channelDeliveries.id })
            .from(channelDeliveries)
            .where(deliveryScope)
            .all()
            .map((row) => row.id);
          const eventIds = tx
            .select({ id: channelEvents.id })
            .from(channelEvents)
            .where(eventScope)
            .all()
            .map((row) => row.id);

          tx.update(channelConnections)
            .set({ enabled: false })
            .where(eq(channelConnections.agent_id, id))
            .run();
          tx.update(channelBindings)
            .set({ state: 'retired' })
            .where(inArray(channelBindings.id, bindings))
            .run();
          tx.update(channelDeliveries)
            .set({ state: 'cancelled', error: 'Bot deleted' })
            .where(
              and(
                deliveryScope,
                notInArray(channelDeliveries.state, ['sent', 'cancelled', 'failed']),
              ),
            )
            .run();

          // Mark even completed events so cleanup never removes their candidate files.
          tx.update(channelEvents)
            .set({
              error: 'Bot deleted',
              state: sql`CASE WHEN ${channelEvents.state} IN ('completed','cancelled','failed') THEN ${channelEvents.state} ELSE 'cancelled' END`,
            })
            .where(eventScope)
            .run();

          return { deliveryIds, eventIds };
        },
        { behavior: 'immediate' },
      );
    },

    tombstone(id: number): void {
      const { sessions, turns, messages } = ownership(db, id);

      db.transaction(
        (tx) => {
          tx.update(automations)
            .set({ enabled: false })
            .where(or(eq(automations.agent_id, id), inArray(automations.session_id, sessions)))
            .run();
          tx.update(webhooks).set({ enabled: false }).where(eq(webhooks.agent_id, id)).run();
          tx.update(channelConnections)
            .set({ enabled: false, state: 'disconnected' })
            .where(eq(channelConnections.agent_id, id))
            .run();
          tx.update(sessionTurns)
            .set({ status: 'cancelled', error: 'Bot deleted' })
            .where(and(inArray(sessionTurns.id, turns), inArray(sessionTurns.status, activeTurns)))
            .run();
          tx.update(botMessages)
            .set({
              status: sql`CASE WHEN ${botMessages.status} IN ('queued','running','waiting') THEN 'failed' ELSE ${botMessages.status} END`,
              delivery_status: sql`CASE WHEN ${botMessages.delivery_status} IN ('pending','sending') THEN 'disabled' ELSE ${botMessages.delivery_status} END`,
            })
            .where(inArray(botMessages.id, sql`(${messages})`))
            .run();

          const now = sql`strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
          tx.update(agents)
            .set({ deleted_at: now, updated_at: now })
            .where(and(eq(agents.id, id), isNull(agents.deleted_at)))
            .run();
        },
        { behavior: 'immediate' },
      );
    },
  };
}
