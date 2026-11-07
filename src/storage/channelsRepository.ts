import { sqlTimestamp, type AppDatabase } from './database.ts';
import { liveChannel } from './liveOwner.ts';

import type { Binding, ChannelsRepository, NewRecord } from '../channel/types.ts';

import type { ChannelEvent } from '../channel/eventTypes.ts';

import type { Connection } from '../channel/connectionTypes.ts';

import type { Delivery } from '../channel/delivery/records.ts';

import type { JsonValue } from '../channel/jsonTypes.ts';

type SqlValue = string | number | null;

type SqlRow = Record<string, SqlValue>;

type ChannelRecord = Connection | Binding | ChannelEvent | Delivery;

type ChannelValues = Partial<ChannelRecord>;

type ConnectionRow = Omit<
  Connection,
  'enabled' | 'allowed_sender_ids' | 'allowed_destination_ids' | 'config'
> & {
  enabled: number;
  allowed_sender_ids: string;
  allowed_destination_ids: string;
  config: string;
};

type EventRow = Omit<ChannelEvent, 'payload' | 'prepared_input' | 'media_artifacts'> & {
  payload: string;
  prepared_input: string | null;
  media_artifacts: string;
};

type DeliveryRow = Omit<Delivery, 'destination' | 'parts'> & { destination: string; parts: string };

const jsonFields = new Set([
  'allowed_sender_ids',
  'allowed_destination_ids',
  'config',
  'payload',
  'prepared_input',
  'media_artifacts',
  'destination',
  'parts',
]);

function sqlValue(key: string, item: JsonValue): SqlValue {
  if (jsonFields.has(key)) return item === null ? null : JSON.stringify(item);
  if (typeof item === 'boolean') return item ? 1 : 0;
  if (item === null || typeof item === 'string' || typeof item === 'number') return item;

  throw new Error('invalid_channel_column');
}

function encode(value: ChannelValues): SqlRow {
  const result: SqlRow = {};

  for (const [key, item] of Object.entries(value) as Array<[string, JsonValue | undefined]>) {
    if (item !== undefined) result[key] = sqlValue(key, item);
  }

  return result;
}

function checked(value: ChannelValues, columns: Set<string>) {
  const encoded = encode(value);

  for (const key of Object.keys(encoded))
    if (!columns.has(key) || key === 'id') throw new Error('invalid_channel_column');

  return encoded;
}

function table<T extends ChannelRecord, R>(
  sqlite: AppDatabase['sqlite'],
  name: string,
  decode: (row: R) => T,
) {
  const columns = new Set(
    sqlite
      .prepare<Array<SqlValue>, { name: string }>(`PRAGMA table_info(${name})`)
      .all()
      .map((row) => row.name),
  );

  /**
   * Reads and decodes a record from this table.
   * @param id - Record ID.
   * @returns The decoded record, or undefined when absent.
   * @throws If SQLite reads or JSON decoding fail.
   */
  function get(id: number): T | undefined {
    const row = sqlite
      .prepare<Array<SqlValue>, R>(`SELECT * FROM ${name} WHERE id = ? AND ${liveChannel[name]}`)
      .get(id);

    return row === undefined ? undefined : decode(row);
  }

  function required(id: number): T {
    const row = get(id);

    if (!row) throw new Error('channel_record_not_found');

    return row;
  }

  return {
    get,

    /**
     * Lists decoded records in ID order with an optional state filter.
     * @param states - Allowed states; an empty array matches nothing.
     * @returns Matching records.
     * @throws If SQLite reads or JSON decoding fail.
     */
    list(states?: Array<string>): Array<T> {
      if (states?.length === 0) return [];

      const clause = ` WHERE ${liveChannel[name]}${states ? ` AND state IN (${states.map(() => '?').join(',')})` : ''}`;

      return sqlite
        .prepare<Array<SqlValue>, R>(`SELECT * FROM ${name}${clause} ORDER BY id`)
        .all(...(states ?? []))
        .map(decode);
    },

    /**
     * Inserts a record with generated timestamps and a database-assigned ID.
     * @param value - New record fields without ID or timestamps.
     * @returns The decoded stored record.
     * @throws If columns are invalid, SQLite rejects the insert, or decoding fails.
     */
    insert(value: NewRecord<T>): T {
      const now = sqlTimestamp();
      const encoded = checked({ ...value, inserted_at: now, updated_at: now }, columns);
      const keys = Object.keys(encoded);

      return sqlite.transaction(() => {
        const result = sqlite
          .prepare(
            `INSERT INTO ${name} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
          )
          .run(...Object.values(encoded));

        return required(Number(result.lastInsertRowid));
      })();
    },

    /**
     * Updates allowed columns and the modification timestamp.
     * @param id - Existing record ID.
     * @param value - Fields to change, excluding ID and timestamps.
     * @returns The decoded updated record.
     * @throws If columns are invalid, the record is absent, or storage/decoding fails.
     */
    update(id: number, value: Partial<NewRecord<T>>): T {
      required(id);
      const encoded = checked({ ...value, updated_at: sqlTimestamp() }, columns);

      return sqlite.transaction(() => {
        sqlite
          .prepare(
            `UPDATE ${name} SET ${Object.keys(encoded)
              .map((key) => `${key} = ?`)
              .join(',')} WHERE id = ?`,
          )
          .run(...Object.values(encoded), id);

        return required(id);
      })();
    },
  };
}

function connectionRecords(sqlite: AppDatabase['sqlite']) {
  const connections = table<Connection, ConnectionRow>(sqlite, 'channel_connections', (row) => ({
    ...row,
    enabled: row.enabled === 1,
    allowed_sender_ids: JSON.parse(row.allowed_sender_ids) as Array<string>,
    allowed_destination_ids: JSON.parse(row.allowed_destination_ids) as Array<string>,
    config: JSON.parse(row.config) as Connection['config'],
  }));

  const bindings = table<Binding, Binding>(sqlite, 'channel_bindings', (row) => row);

  return {
    /**
     * Lists connections in ID order.
     * @returns Decoded connection records.
     */
    listConnections: () => connections.list(),

    /**
     * Finds a connection by ID.
     * @param id - Connection ID.
     * @returns The connection, or undefined when absent.
     */
    getConnection: connections.get,

    /**
     * Inserts a connection with generated timestamps.
     * @param value - New connection fields.
     * @returns The stored connection.
     * @throws If columns, constraints, or encoded JSON are invalid.
     */
    insertConnection: connections.insert,

    /**
     * Updates a connection's allowed fields and timestamp.
     * @param id - Connection ID.
     * @param value - Fields to change.
     * @returns The stored connection.
     * @throws If the record is absent or columns, constraints, or JSON are invalid.
     */
    updateConnection: connections.update,

    /**
     * Lists bindings in ID order, optionally for one connection.
     * @param id - Connection ID; omit to include all connections.
     * @returns Matching binding records.
     */
    listBindings: (id?: number) =>
      bindings.list().filter((binding) => id === undefined || binding.connection_id === id),

    /**
     * Finds a binding by ID.
     * @param id - Binding ID.
     * @returns The binding, or undefined when absent.
     */
    getBinding: bindings.get,

    /**
     * Inserts a binding with generated timestamps.
     * @param value - New binding fields.
     * @returns The stored binding.
     * @throws If columns or database constraints are invalid.
     */
    insertBinding: bindings.insert,

    /**
     * Updates a binding's allowed fields and timestamp.
     * @param id - Binding ID.
     * @param value - Fields to change.
     * @returns The stored binding.
     * @throws If the record is absent or columns or database constraints are invalid.
     */
    updateBinding: bindings.update,
  };
}

function eventRecords(events: ReturnType<typeof table<ChannelEvent, EventRow>>) {
  return {
    /**
     * Lists events in ID order, optionally limited to states.
     * @param states - Allowed states; omit for all, or pass an empty array for none.
     * @returns Decoded event records.
     * @throws If SQLite reads or stored JSON decoding fail.
     */
    listEvents: events.list,

    /**
     * Finds an event by ID.
     * @param id - Event ID.
     * @returns The decoded event, or undefined when absent.
     * @throws If SQLite reads or stored JSON decoding fail.
     */
    getEvent: events.get,

    /**
     * Inserts an event with generated timestamps and encoded JSON fields.
     * @param value - New event fields.
     * @returns The decoded stored event.
     * @throws If columns, constraints, or JSON encoding/decoding fail.
     */
    insertEvent: events.insert,

    /**
     * Updates an event's allowed fields and timestamp.
     * @param id - Event ID.
     * @param value - Fields to change.
     * @returns The decoded stored event.
     * @throws If the record is absent or columns, constraints, or JSON are invalid.
     */
    updateEvent: events.update,
  };
}

function deliveryRecords(deliveries: ReturnType<typeof table<Delivery, DeliveryRow>>) {
  return {
    /**
     * Lists deliveries in ID order, optionally limited to states.
     * @param states - Allowed states; omit for all, or pass an empty array for none.
     * @returns Decoded delivery records.
     * @throws If SQLite reads or stored JSON decoding fail.
     */
    listDeliveries: deliveries.list,

    /**
     * Finds a delivery by ID.
     * @param id - Delivery ID.
     * @returns The decoded delivery, or undefined when absent.
     * @throws If SQLite reads or stored JSON decoding fail.
     */
    getDelivery: deliveries.get,

    /**
     * Inserts a delivery with generated timestamps and encoded JSON fields.
     * @param value - New delivery fields.
     * @returns The decoded stored delivery.
     * @throws If columns, constraints, or JSON encoding/decoding fail.
     */
    insertDelivery: deliveries.insert,

    /**
     * Updates a delivery's allowed fields and timestamp.
     * @param id - Delivery ID.
     * @param value - Fields to change.
     * @returns The decoded stored delivery.
     * @throws If the record is absent or columns, constraints, or JSON are invalid.
     */
    updateDelivery: deliveries.update,
  };
}

/**
 * Creates channel persistence with checked column names and JSON conversion.
 * @param database - Open SQLite connection container.
 * @returns Connection, binding, event, delivery, and transaction operations.
 * @throws If table metadata cannot be read.
 */
export function createChannelsRepository(
  database: Pick<AppDatabase, 'sqlite'>,
): ChannelsRepository {
  const sqlite = database.sqlite;
  const records = connectionRecords(sqlite);
  const events = table<ChannelEvent, EventRow>(sqlite, 'channel_events', (row) => ({
    ...row,
    payload: JSON.parse(row.payload) as ChannelEvent['payload'],
    prepared_input:
      row.prepared_input === null
        ? null
        : (JSON.parse(row.prepared_input) as ChannelEvent['prepared_input']),
    media_artifacts: JSON.parse(row.media_artifacts) as ChannelEvent['media_artifacts'],
  }));

  const deliveries = table<Delivery, DeliveryRow>(sqlite, 'channel_deliveries', (row) => ({
    ...row,
    destination: JSON.parse(row.destination) as Delivery['destination'],
    parts: JSON.parse(row.parts) as Delivery['parts'],
  }));

  return {
    ...records,

    /**
     * Runs synchronous channel work in a deferred SQLite transaction.
     * @param operation - Work to commit together or roll back on failure.
     * @returns The operation's result.
     * @throws If the operation or transaction fails.
     */
    transaction: (operation) => sqlite.transaction(operation)(),

    ...eventRecords(events),
    ...deliveryRecords(deliveries),
  };
}
