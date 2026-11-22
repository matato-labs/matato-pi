import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';

import type {
  BotMessage,
  BotMessagesRepository,
  MessageQuery,
} from '../domain/botMessages/index.ts';

import type { AppDatabase } from './database.ts';
import { liveMessage } from './liveOwner.ts';
import { botMessages } from './schema.ts';

function record(row: typeof botMessages.$inferSelect): BotMessage {
  return {
    id: row.id,
    parentId: row.parent_id,
    sourceSessionId: row.source_session_id,
    recipientId: row.recipient_id,
    sessionId: row.session_id,
    generation: row.generation,
    message: row.message,
    threadMode: row.thread_mode as BotMessage['threadMode'],
    status: row.status as BotMessage['status'],
    result: row.result,
    started: row.started,
    deliveryStatus: row.delivery_status as BotMessage['deliveryStatus'],
    insertedAt: row.inserted_at,
    updatedAt: row.updated_at,
  };
}

function queryWhere(query: MessageQuery) {
  const equalities = [
    [botMessages.parent_id, query.parentId],
    [botMessages.source_session_id, query.sourceSessionId],
    [botMessages.recipient_id, query.recipientId],
    [botMessages.session_id, query.sessionId],
    [botMessages.generation, query.generation],
    [botMessages.thread_mode, query.threadMode],
  ] as const;

  return and(
    ...equalities.map(([column, value]) => {
      if (value === undefined) return undefined;
      return value === null ? isNull(column) : eq(column, value);
    }),
    query.statuses === undefined ? undefined : inArray(botMessages.status, query.statuses),
    query.deliveryStatuses === undefined
      ? undefined
      : inArray(botMessages.delivery_status, query.deliveryStatuses),
    query.childrenOnly ? isNotNull(botMessages.parent_id) : undefined,
  );
}

function executionFields(message: BotMessage) {
  return {
    // Bind explicit undefined as NULL instead of letting Drizzle skip it or use a default.
    session_id: message.sessionId ?? null,
    status: message.status ?? sql`null`,
    result: message.result ?? null,
    started: sql`${Number(message.started)}`,
    delivery_status: message.deliveryStatus ?? sql`null`,
    updated_at: message.updatedAt ?? sql`null`,
  };
}

/**
 * Prepares the SQLite adapter for bot-to-bot messages.
 * @param database - Open application database.
 * @returns Message persistence and immediate transaction operations.
 */
export function createBotMessagesRepository({ db }: AppDatabase): BotMessagesRepository {
  const live = liveMessage(db);

  /**
   * Finds a bot message by ID.
   * @param id - Message ID.
   * @returns The message, or null when absent.
   */
  const get = (id: string): BotMessage | null => {
    const row = db
      .select()
      .from(botMessages)
      .where(and(eq(botMessages.id, id), live))
      .get();

    return row ? record(row) : null;
  };

  return {
    get,

    /**
     * Lists matching messages in insertion timestamp and ID order.
     * @param query - Optional message filters; omitted filters match all messages.
     * @returns Matching messages.
     */
    list(query = {}) {
      return db
        .select()
        .from(botMessages)
        .where(and(live, queryWhere(query)))
        .orderBy(botMessages.inserted_at, botMessages.id)
        .all()
        .map(record);
    },

    /**
     * Persists a new message.
     * @param message - Complete message record.
     * @returns The stored message.
     * @throws If SQLite rejects the insert, including duplicate IDs.
     */
    insert(message) {
      return db.transaction(
        (tx) => {
          tx.insert(botMessages)
            .values({
              ...executionFields(message),
              id: message.id,
              parent_id: message.parentId,
              source_session_id: message.sourceSessionId,
              recipient_id: message.recipientId,
              generation: message.generation,
              message: message.message,
              thread_mode: message.threadMode,
              inserted_at: message.insertedAt,
            })
            .run();

          const stored = get(message.id);

          if (!stored) throw new Error('Bot message owner not found');

          return stored;
        },
        { behavior: 'immediate' },
      );
    },

    /**
     * Updates persisted execution and delivery fields of a message.
     * @param id - Existing message ID.
     * @param changes - Message fields to merge with the stored record.
     * @returns The stored message after the update.
     * @throws If the message does not exist or SQLite rejects the update.
     */
    update(id, changes) {
      const current = get(id);

      if (!current) throw new Error('Bot message not found');

      const next = { ...current, ...changes };
      db.update(botMessages).set(executionFields(next)).where(eq(botMessages.id, next.id)).run();

      return get(id)!;
    },

    /**
     * Runs synchronous work in an immediate SQLite transaction.
     * @param operation - Work to commit together or roll back on failure.
     * @returns The operation's result.
     * @throws If the operation or transaction fails.
     */
    transaction: (operation) => db.transaction(operation, { behavior: 'immediate' }),
  };
}
