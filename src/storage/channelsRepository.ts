import type { AppDatabase } from './database.js';
import type {
  Binding,
  ChannelEvent,
  ChannelsRepository,
  Connection,
  Delivery,
  JsonValue,
  NewRecord,
} from '../channel/types.js';

type SqlValue = string | number | null;
type SqlRow = Record<string, SqlValue>;
type ChannelRecord = Connection | Binding | ChannelEvent | Delivery;
type ChannelValues = Partial<ChannelRecord>;
type ConnectionRow = Omit<Connection, 'enabled' | 'allowed_sender_ids' | 'allowed_destination_ids' | 'config'> & {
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
const timestamp = () => new Date().toISOString().replace('T', ' ').replace('Z', '000');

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

export function createChannelsRepository(database: Pick<AppDatabase, 'sqlite'>): ChannelsRepository {
  const sqlite = database.sqlite;
  function table<T extends ChannelRecord, R>(name: string, decode: (row: R) => T) {
    const columns = new Set(
      sqlite
        .prepare<Array<SqlValue>, { name: string }>(`PRAGMA table_info(${name})`)
        .all()
        .map((row) => row.name),
    );
    function checked(value: ChannelValues) {
      const encoded = encode(value);
      for (const key of Object.keys(encoded))
        if (!columns.has(key) || key === 'id') throw new Error('invalid_channel_column');
      return encoded;
    }
    function get(id: number): T | undefined {
      const row = sqlite.prepare<Array<SqlValue>, R>(`SELECT * FROM ${name} WHERE id = ?`).get(id);
      return row === undefined ? undefined : decode(row);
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
        const clause = states ? ` WHERE state IN (${states.map(() => '?').join(',')})` : '';
        return sqlite
          .prepare<Array<SqlValue>, R>(`SELECT * FROM ${name}${clause} ORDER BY id`)
          .all(...(states ?? []))
          .map(decode);
      },
      insert(value: NewRecord<T>): T {
        const now = timestamp();
        const encoded = checked({ ...value, inserted_at: now, updated_at: now });
        const keys = Object.keys(encoded);
        const result = sqlite
          .prepare(`INSERT INTO ${name} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
          .run(...Object.values(encoded));
        return required(Number(result.lastInsertRowid));
      },
      update(id: number, value: Partial<NewRecord<T>>): T {
        const encoded = checked({ ...value, updated_at: timestamp() });
        sqlite
          .prepare(
            `UPDATE ${name} SET ${Object.keys(encoded)
              .map((key) => `${key} = ?`)
              .join(',')} WHERE id = ?`,
          )
          .run(...Object.values(encoded), id);
        return required(id);
      },
    };
  }
  const connections = table<Connection, ConnectionRow>('channel_connections', (row) => ({
    ...row,
    enabled: row.enabled === 1,
    allowed_sender_ids: JSON.parse(row.allowed_sender_ids) as Array<string>,
    allowed_destination_ids: JSON.parse(row.allowed_destination_ids) as Array<string>,
    config: JSON.parse(row.config) as Connection['config'],
  }));
  const bindings = table<Binding, Binding>('channel_bindings', (row) => row);
  const events = table<ChannelEvent, EventRow>('channel_events', (row) => ({
    ...row,
    payload: JSON.parse(row.payload) as ChannelEvent['payload'],
    prepared_input:
      row.prepared_input === null ? null : (JSON.parse(row.prepared_input) as ChannelEvent['prepared_input']),
    media_artifacts: JSON.parse(row.media_artifacts) as ChannelEvent['media_artifacts'],
  }));
  const deliveries = table<Delivery, DeliveryRow>('channel_deliveries', (row) => ({
    ...row,
    destination: JSON.parse(row.destination) as Delivery['destination'],
    parts: JSON.parse(row.parts) as Delivery['parts'],
  }));
  return {
    transaction: (operation) => sqlite.transaction(operation)(),
    listConnections: () => connections.list(),
    getConnection: connections.get,
    insertConnection: connections.insert,
    updateConnection: connections.update,
    listBindings: (id) => bindings.list().filter((binding) => id === undefined || binding.connection_id === id),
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
  };
}
