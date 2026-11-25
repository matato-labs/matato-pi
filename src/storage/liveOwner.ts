import { and, eq, exists, isNotNull, isNull, not, notExists, or, sql } from 'drizzle-orm';
import { alias, type SQLiteColumn } from 'drizzle-orm/sqlite-core';

import type { AppDatabase } from './database.ts';
import {
  agents,
  botMessages,
  channelBindings,
  channelConnections,
  channelDeliveries,
  channelEvents,
  remoteSessions,
  sessionTurns,
} from './schema.ts';

type Db = AppDatabase['db'];

const owner = alias(agents, 'live_owner');
const session = alias(remoteSessions, 'live_session');
const binding = alias(channelBindings, 'live_binding');
const connection = alias(channelConnections, 'live_connection');
const eventTurn = alias(sessionTurns, 'event_turn');
const deliveryTurn = alias(sessionTurns, 'delivery_turn');

/** Archived owners remain readable. Only tombstones hide records. */
export const liveAgent = (db: Db, agentId: SQLiteColumn) =>
  notExists(
    db
      .select({ id: owner.id })
      .from(owner)
      .where(and(eq(owner.id, agentId), isNotNull(owner.deleted_at))),
  );

export const liveSession = (db: Db, sessionId: SQLiteColumn) =>
  notExists(
    db
      .select({ id: session.id })
      .from(session)
      .where(and(eq(session.id, sessionId), not(liveAgent(db, session.agent_id)))),
  );

const messageOwner = alias(botMessages, 'message_owner');

// Walk only this candidate's ancestors. UNION also terminates corrupt parent cycles.
export const liveMessage = (db: Db) => sql`NOT EXISTS (
  WITH RECURSIVE ancestors(id) AS (
    SELECT ${botMessages.id}
    UNION
    SELECT parent.parent_id FROM bot_messages parent
      JOIN ancestors ON parent.id = ancestors.id
      WHERE parent.parent_id IS NOT NULL
  )
  SELECT 1 FROM ancestors
    JOIN bot_messages message_owner ON ${messageOwner.id} = ancestors.id
    WHERE NOT (${liveAgent(db, messageOwner.recipient_id)}
      AND ${liveSession(db, messageOwner.source_session_id)}
      AND ${liveSession(db, messageOwner.session_id)})
)`;

export const liveTurn = (db: Db, turn: { session_id: SQLiteColumn; source_key: SQLiteColumn }) =>
  and(
    liveSession(db, turn.session_id),
    notExists(
      db
        .select({ id: botMessages.id })
        .from(botMessages)
        .where(
          and(
            eq(
              botMessages.id,
              sql`CASE
        WHEN ${turn.source_key} LIKE 'bot-message:%' THEN substr(${turn.source_key},13)
        WHEN ${turn.source_key} LIKE 'bot-result:%' THEN substr(${turn.source_key},12)
      END`,
            ),
            not(liveMessage(db)),
          ),
        ),
    ),
  );

const liveConnection = (db: Db, id: SQLiteColumn) =>
  exists(
    db
      .select({ id: connection.id })
      .from(connection)
      .where(and(eq(connection.id, id), liveAgent(db, connection.agent_id))),
  );

const liveBinding = (db: Db, id: SQLiteColumn) =>
  or(
    isNull(id),
    exists(
      db
        .select({ id: binding.id })
        .from(binding)
        .where(and(eq(binding.id, id), liveSession(db, binding.session_id))),
    ),
  );

export const liveChannel = (db: Db) => ({
  channel_connections: liveAgent(db, channelConnections.agent_id),
  channel_bindings: and(
    liveConnection(db, channelBindings.connection_id),
    liveSession(db, channelBindings.session_id),
  ),
  channel_events: and(
    liveBinding(db, channelEvents.binding_id),
    notExists(
      db
        .select({ id: eventTurn.id })
        .from(eventTurn)
        .where(and(eq(eventTurn.id, channelEvents.turn_id), not(liveTurn(db, eventTurn)!))),
    ),
    liveConnection(db, channelEvents.connection_id),
    liveSession(db, channelEvents.admission_session_id),
  ),
  channel_deliveries: and(
    liveBinding(db, channelDeliveries.binding_id),
    notExists(
      db
        .select({ id: deliveryTurn.id })
        .from(deliveryTurn)
        .where(
          and(
            sql`${channelDeliveries.source_key} LIKE 'turn:%'`,
            eq(deliveryTurn.id, sql`substr(${channelDeliveries.source_key},6)`),
            not(liveTurn(db, deliveryTurn)!),
          ),
        ),
    ),
    notExists(
      db
        .select({ id: botMessages.id })
        .from(botMessages)
        .where(
          and(
            sql`${channelDeliveries.source_key} LIKE 'bot-result:%'`,
            eq(botMessages.id, sql`substr(${channelDeliveries.source_key},12)`),
            not(liveMessage(db)),
          ),
        ),
    ),
    liveConnection(db, channelDeliveries.connection_id),
  ),
});
