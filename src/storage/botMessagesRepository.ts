import type {
  BotMessage,
  BotMessagesRepository,
  DeliveryStatus,
  MessageQuery,
  MessageStatus,
  ThreadMode,
} from '../domain/botMessages/index.js';

import type { AppDatabase } from './database.js';
import { liveMessage } from './liveOwner.js';

type MessageRow = {
  id: string;
  parent_id: string | null;
  source_session_id: string;
  recipient_id: number;
  session_id: string | null;
  generation: string;
  message: string;
  thread_mode: ThreadMode;
  status: MessageStatus;
  result: string | null;
  started: number;
  delivery_status: DeliveryStatus;
  inserted_at: string;
  updated_at: string;
};

function record(row: MessageRow): BotMessage {
  return {
    id: row.id,
    parentId: row.parent_id,
    sourceSessionId: row.source_session_id,
    recipientId: row.recipient_id,
    sessionId: row.session_id,
    generation: row.generation,
    message: row.message,
    threadMode: row.thread_mode,
    status: row.status,
    result: row.result,
    started: row.started === 1,
    deliveryStatus: row.delivery_status,
    insertedAt: row.inserted_at,
    updatedAt: row.updated_at,
  };
}

function queryWhere(query: MessageQuery) {
  const clauses: Array<string> = [liveMessage];
  const values: Array<string | number> = [];
  const equalities: Array<[string, string | number | null | undefined]> = [
    ['parent_id', query.parentId],
    ['source_session_id', query.sourceSessionId],
    ['recipient_id', query.recipientId],
    ['session_id', query.sessionId],
    ['generation', query.generation],
    ['thread_mode', query.threadMode],
  ];

  for (const [column, value] of equalities) {
    if (value === undefined) continue;
    if (value === null) clauses.push(`${column} IS NULL`);
    else {
      clauses.push(`${column} = ?`);
      values.push(value);
    }
  }

  for (const [column, list] of [
    ['status', query.statuses],
    ['delivery_status', query.deliveryStatuses],
  ] as const) {
    if (list === undefined) continue;
    clauses.push(`${column} IN (${list.map(() => '?').join(',')})`);
    values.push(...list);
  }

  if (query.childrenOnly) clauses.push('parent_id IS NOT NULL');

  return { sql: clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '', values };
}

/**
 * Prepares the SQLite adapter for bot-to-bot messages.
 * @param database - Open application database.
 * @returns Message persistence and immediate transaction operations.
 */
export function createBotMessagesRepository({ sqlite }: AppDatabase): BotMessagesRepository {
  const getStatement = sqlite.prepare<[string], MessageRow>(
    `SELECT * FROM bot_messages WHERE id = ? AND ${liveMessage}`,
  );

  const insertStatement = sqlite.prepare<Omit<BotMessage, 'started'> & { started: number }>(`
    INSERT INTO bot_messages (id,parent_id,source_session_id,recipient_id,session_id,generation,
      message,thread_mode,status,result,started,delivery_status,inserted_at,updated_at)
    VALUES (@id,@parentId,@sourceSessionId,@recipientId,@sessionId,@generation,
      @message,@threadMode,@status,@result,@started,@deliveryStatus,@insertedAt,@updatedAt)
  `);

  const updateStatement = sqlite.prepare<Omit<BotMessage, 'started'> & { started: number }>(`
    UPDATE bot_messages SET session_id=@sessionId,status=@status,result=@result,started=@started,
      delivery_status=@deliveryStatus,updated_at=@updatedAt WHERE id=@id
  `);

  /**
   * Finds a bot message by ID.
   * @param id - Message ID.
   * @returns The message, or null when absent.
   */
  const get = (id: string): BotMessage | null => {
    const row = getStatement.get(id);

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
      const { sql, values } = queryWhere(query);

      return sqlite
        .prepare<Array<string | number>, MessageRow>(
          `SELECT * FROM bot_messages${sql} ORDER BY inserted_at ASC, id ASC`,
        )
        .all(...values)
        .map(record);
    },

    /**
     * Persists a new message.
     * @param message - Complete message record.
     * @returns The stored message.
     * @throws If SQLite rejects the insert, including duplicate IDs.
     */
    insert(message) {
      return sqlite
        .transaction(() => {
          insertStatement.run({ ...message, started: Number(message.started) });
          const stored = get(message.id);

          if (!stored) throw new Error('Bot message owner not found');

          return stored;
        })
        .immediate();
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
      updateStatement.run({ ...next, started: Number(next.started) });

      return get(id)!;
    },

    /**
     * Runs synchronous work in an immediate SQLite transaction.
     * @param operation - Work to commit together or roll back on failure.
     * @returns The operation's result.
     * @throws If the operation or transaction fails.
     */
    transaction: (operation) => sqlite.transaction(operation).immediate(),
  };
}
