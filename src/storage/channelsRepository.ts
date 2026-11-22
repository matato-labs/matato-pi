import { and, eq, getTableColumns, getTableName, inArray, sql, type SQL } from 'drizzle-orm';
import type { SQLiteInsertValue, SQLiteUpdateSetSource } from 'drizzle-orm/sqlite-core';

import type { Binding, ChannelsRepository, NewRecord } from '../channel/types.ts';
import type { ChannelEvent } from '../channel/eventTypes.ts';
import type { Connection } from '../channel/connectionTypes.ts';
import type { Delivery } from '../channel/delivery/records.ts';
import type { JsonValue } from '../channel/jsonTypes.ts';

import { sqlTimestamp, type AppDatabase } from './database.ts';
import { liveChannel } from './liveOwner.ts';
import { channelBindings, channelConnections, channelDeliveries, channelEvents } from './schema.ts';

type SqlValue = string | number | null;

type ChannelRecord = Connection | Binding | ChannelEvent | Delivery;

type ChannelTable =
  | typeof channelConnections
  | typeof channelBindings
  | typeof channelEvents
  | typeof channelDeliveries;

type Db = AppDatabase['db'];

const jsonFields = new Set([
  'allowed_sender_ids',
  'allowed_destination_ids',
  'config',
  'payload',
  'destination',
  'parts',
]);

function sqlValue(key: string, item: JsonValue): SqlValue {
  if (jsonFields.has(key)) return item === null ? null : JSON.stringify(item);
  if (typeof item === 'boolean') return item ? 1 : 0;
  if (item === null || typeof item === 'string' || typeof item === 'number') return item;

  throw new Error('invalid_channel_column');
}

function checked(value: Partial<ChannelRecord>, columns: Set<string>) {
  const encoded: Record<string, SqlValue | SQL> = {};

  for (const [key, item] of Object.entries(value) as Array<[string, JsonValue | undefined]>) {
    if (item === undefined) continue;
    if (!columns.has(key) || key === 'id') throw new Error('invalid_channel_column');

    const converted = sqlValue(key, item);
    // Do not coerce the encoded SQLite value through Drizzle's boolean mapper again.
    encoded[key] = key === 'enabled' ? sql`${converted}` : converted;
  }

  return encoded;
}

function table<S extends ChannelTable, T extends ChannelRecord>(
  db: Db,
  schema: S,
  live: ReturnType<typeof liveChannel>,
  decode: (row: S['$inferSelect']) => T,
) {
  const columns = new Set(Object.keys(getTableColumns(schema)));
  const visible = live[getTableName(schema)];

  function get(id: number): T | undefined {
    const row = db
      .select()
      .from(schema)
      .where(and(eq(schema.id, id), visible))
      .get();

    return row === undefined ? undefined : decode(row as S['$inferSelect']);
  }

  function required(id: number): T {
    const row = get(id);

    if (!row) throw new Error('channel_record_not_found');

    return row;
  }

  return {
    get,

    list(states?: Array<string>): Array<T> {
      if (states?.length === 0) return [];

      return db
        .select()
        .from(schema)
        .where(and(visible, states ? inArray(schema.state, states) : undefined))
        .orderBy(schema.id)
        .all()
        .map((row) => decode(row as S['$inferSelect']));
    },

    insert(value: NewRecord<T>): T {
      const now = sqlTimestamp();
      const encoded = checked({ ...value, inserted_at: now, updated_at: now }, columns);

      return db.transaction((tx) => {
        const result = tx
          .insert(schema)
          .values(encoded as SQLiteInsertValue<S>)
          .run();

        return required(Number(result.lastInsertRowid));
      });
    },

    update(id: number, value: Partial<NewRecord<T>>): T {
      required(id);
      const encoded = checked({ ...value, updated_at: sqlTimestamp() }, columns);

      return db.transaction((tx) => {
        tx.update(schema)
          .set(encoded as SQLiteUpdateSetSource<S>)
          .where(eq(schema.id, id))
          .run();

        return required(id);
      });
    },
  };
}

/**
 * Creates channel persistence with checked column names and JSON conversion.
 * @param database - Open application database.
 * @returns Connection, binding, event, delivery, and deferred transaction operations.
 */
export function createChannelsRepository({ db }: Pick<AppDatabase, 'db'>): ChannelsRepository {
  const live = liveChannel(db);
  const connections = table(db, channelConnections, live, (row): Connection => ({
    ...row,
    provider: row.provider as Connection['provider'],
    mode: row.mode as Connection['mode'],
    state: row.state as Connection['state'],
    allowed_sender_ids: JSON.parse(row.allowed_sender_ids) as Array<string>,
    allowed_destination_ids: JSON.parse(row.allowed_destination_ids) as Array<string>,
    config: JSON.parse(row.config) as Connection['config'],
  }));

  const bindings = table(db, channelBindings, live, (row) => row);
  const events = table(db, channelEvents, live, (row): ChannelEvent => {
    // Keep historical media columns in storage, but never expose them to channel admission.
    const { prepared_input: _preparedInput, media_artifacts: _mediaArtifacts, ...event } = row;

    return {
      ...event,
      state: event.state as ChannelEvent['state'],
      interaction_ack_state: event.interaction_ack_state as ChannelEvent['interaction_ack_state'],
      payload: JSON.parse(event.payload) as ChannelEvent['payload'],
    };
  });

  const deliveries = table(db, channelDeliveries, live, (row): Delivery => ({
    ...row,
    purpose: row.purpose as Delivery['purpose'],
    state: row.state as Delivery['state'],
    operation: row.operation as Delivery['operation'],
    destination: JSON.parse(row.destination) as Delivery['destination'],
    parts: JSON.parse(row.parts) as Delivery['parts'],
  }));

  return {
    listConnections: () => connections.list(),
    getConnection: connections.get,
    insertConnection: connections.insert,
    updateConnection: connections.update,

    listBindings: (id?: number) =>
      bindings.list().filter((binding) => id === undefined || binding.connection_id === id),
    getBinding: bindings.get,
    insertBinding: bindings.insert,
    updateBinding: bindings.update,

    listEvents: events.list,
    getEvent: events.get,
    insertEvent: events.insert,
    updateEvent: events.update,

    listDeliveries: deliveries.list,
    getDelivery: deliveries.get,
    insertDelivery: deliveries.insert,
    updateDelivery: deliveries.update,

    transaction: (operation) => db.transaction(operation),
  };
}
