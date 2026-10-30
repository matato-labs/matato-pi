import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.js';
import { observeQueries, type QueryObserver } from './queryMetrics.js';

// This DDL is the final output of both Ecto migrations, including the retained auth tables.
export const schemaSql = `
CREATE TABLE settings (id INTEGER CONSTRAINT settings_singleton CHECK (id = 1) PRIMARY KEY, model TEXT, thinking_level TEXT DEFAULT 'off' NOT NULL, inserted_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE configuration (key TEXT PRIMARY KEY, value TEXT NOT NULL, inserted_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE secrets (key TEXT PRIMARY KEY, ciphertext BLOB NOT NULL, inserted_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE administrators (id INTEGER PRIMARY KEY, email TEXT NOT NULL, password_hash BLOB NOT NULL, password_salt BLOB NOT NULL, inserted_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE account_tokens (id INTEGER PRIMARY KEY AUTOINCREMENT, administrator_id INTEGER NOT NULL CONSTRAINT account_tokens_administrator_id_fkey REFERENCES administrators(id) ON DELETE CASCADE, token_hash BLOB NOT NULL, kind TEXT NOT NULL, name TEXT, expires_at TEXT, inserted_at TEXT NOT NULL);
CREATE UNIQUE INDEX account_tokens_token_hash_index ON account_tokens(token_hash);
CREATE INDEX account_tokens_administrator_id_index ON account_tokens(administrator_id);
CREATE TABLE agents (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, avatar_ref TEXT, instructions TEXT DEFAULT '' NOT NULL, model TEXT, thinking_level TEXT, archived_at TEXT, inserted_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE UNIQUE INDEX agents_name_index ON agents(name);
CREATE INDEX agents_archived_at_name_id_index ON agents(archived_at,name,id);
CREATE TABLE remote_sessions (id TEXT PRIMARY KEY, name TEXT NOT NULL, session_file TEXT, pi_session_id TEXT, agent_id INTEGER CONSTRAINT remote_sessions_agent_id_fkey REFERENCES agents(id) ON DELETE RESTRICT, pinned_at TEXT, archived_at TEXT, last_activity_at TEXT, source TEXT DEFAULT 'web' NOT NULL, status TEXT NOT NULL, inserted_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX remote_sessions_updated_at_index ON remote_sessions(updated_at);
CREATE INDEX remote_sessions_status_index ON remote_sessions(status);
CREATE UNIQUE INDEX remote_sessions_session_file_index ON remote_sessions(session_file);
CREATE INDEX remote_sessions_agent_id_archived_at_pinned_at_last_activity_at_id_index ON remote_sessions(agent_id,archived_at,pinned_at,last_activity_at,id);
CREATE TABLE automations (id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id INTEGER NOT NULL CONSTRAINT automations_agent_id_fkey REFERENCES agents(id) ON DELETE RESTRICT, session_id TEXT NOT NULL CONSTRAINT automations_session_id_fkey REFERENCES remote_sessions(id), job_name TEXT NOT NULL, enabled INTEGER DEFAULT true NOT NULL, schedule TEXT NOT NULL, user_prompt TEXT NOT NULL, can_overlap INTEGER DEFAULT false NOT NULL, inserted_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE UNIQUE INDEX automations_job_name_index ON automations(job_name);
CREATE INDEX automations_agent_id_index ON automations(agent_id);
CREATE UNIQUE INDEX automations_session_id_index ON automations(session_id);
CREATE TABLE bot_messages (id TEXT PRIMARY KEY, parent_id TEXT, source_session_id TEXT NOT NULL, recipient_id INTEGER NOT NULL, session_id TEXT, generation TEXT NOT NULL, message TEXT NOT NULL, thread_mode TEXT DEFAULT 'standing' NOT NULL, status TEXT NOT NULL, result TEXT, started INTEGER DEFAULT false NOT NULL, delivery_status TEXT DEFAULT 'disabled' NOT NULL, inserted_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX bot_messages_source_session_id_generation_index ON bot_messages(source_session_id,generation);
CREATE INDEX bot_messages_session_id_status_index ON bot_messages(session_id,status);
CREATE INDEX bot_messages_source_session_id_recipient_id_thread_mode_index ON bot_messages(source_session_id,recipient_id,thread_mode);
CREATE INDEX bot_messages_parent_id_index ON bot_messages(parent_id);
CREATE INDEX bot_messages_delivery_status_status_index ON bot_messages(delivery_status,status);
CREATE TABLE session_turns (id TEXT PRIMARY KEY, session_id TEXT NOT NULL CONSTRAINT session_turns_session_id_fkey REFERENCES remote_sessions(id) ON DELETE CASCADE, source_key TEXT NOT NULL, source_kind TEXT NOT NULL, input TEXT NOT NULL, status TEXT NOT NULL, result TEXT, response TEXT, error TEXT, started_at TEXT, inserted_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE UNIQUE INDEX session_turns_source_key_index ON session_turns(source_key);
CREATE INDEX session_turns_status_inserted_at_index ON session_turns(status,inserted_at);
CREATE UNIQUE INDEX session_turns_admitted ON session_turns(session_id) WHERE status IN ('dispatching', 'running', 'waiting', 'uncertain');
CREATE TABLE channel_connections (id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT NOT NULL, label TEXT NOT NULL, secret_ref TEXT NOT NULL, bot_id TEXT, credential_fingerprint TEXT, enabled INTEGER DEFAULT false NOT NULL, mode TEXT NOT NULL, state TEXT DEFAULT 'disconnected' NOT NULL, last_error TEXT, epoch INTEGER DEFAULT 1 NOT NULL, cursor TEXT, next_attempt_at TEXT, agent_id INTEGER CONSTRAINT channel_connections_agent_id_fkey REFERENCES agents(id), allowed_sender_ids TEXT DEFAULT '[]' NOT NULL, allowed_destination_ids TEXT DEFAULT '[]' NOT NULL, config TEXT DEFAULT '{}' NOT NULL, inserted_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE UNIQUE INDEX channel_connections_provider_bot_id_index ON channel_connections(provider,bot_id) WHERE state = 'connected';
CREATE TABLE channel_bindings (id INTEGER PRIMARY KEY AUTOINCREMENT, connection_id INTEGER NOT NULL CONSTRAINT channel_bindings_connection_id_fkey REFERENCES channel_connections(id), channel_key TEXT NOT NULL, guild_key TEXT DEFAULT '' NOT NULL, thread_key TEXT DEFAULT '' NOT NULL, scope_key TEXT NOT NULL, session_id TEXT, state TEXT DEFAULT 'active' NOT NULL, epoch INTEGER DEFAULT 1 NOT NULL, inserted_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE UNIQUE INDEX channel_route ON channel_bindings(connection_id,channel_key,guild_key,thread_key,scope_key) WHERE state = 'active';
CREATE UNIQUE INDEX channel_bindings_session_id_index ON channel_bindings(session_id);
CREATE TABLE channel_events (id INTEGER PRIMARY KEY AUTOINCREMENT, connection_id INTEGER NOT NULL CONSTRAINT channel_events_connection_id_fkey REFERENCES channel_connections(id), binding_id INTEGER CONSTRAINT channel_events_binding_id_fkey REFERENCES channel_bindings(id), event_key TEXT NOT NULL, connection_epoch INTEGER NOT NULL, binding_epoch INTEGER, payload TEXT NOT NULL, prepared_input TEXT, media_artifacts TEXT DEFAULT ('{}') NOT NULL, state TEXT DEFAULT 'pending' NOT NULL, turn_id TEXT, admission_session_id TEXT, interaction_ack_state TEXT, error TEXT, inserted_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE UNIQUE INDEX channel_events_connection_id_event_key_index ON channel_events(connection_id,event_key);
CREATE TABLE channel_deliveries (id INTEGER PRIMARY KEY AUTOINCREMENT, connection_id INTEGER NOT NULL CONSTRAINT channel_deliveries_connection_id_fkey REFERENCES channel_connections(id), binding_id INTEGER CONSTRAINT channel_deliveries_binding_id_fkey REFERENCES channel_bindings(id), source_key TEXT NOT NULL, purpose TEXT NOT NULL, connection_epoch INTEGER NOT NULL, binding_epoch INTEGER, destination TEXT NOT NULL, state TEXT DEFAULT 'pending' NOT NULL, operation TEXT DEFAULT 'send' NOT NULL, error TEXT, parts TEXT DEFAULT '[]' NOT NULL, current_part INTEGER DEFAULT 0 NOT NULL, inserted_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE UNIQUE INDEX channel_deliveries_source_key_binding_id_index ON channel_deliveries(source_key,binding_id);
CREATE UNIQUE INDEX channel_explicit_source ON channel_deliveries(source_key) WHERE binding_id IS NULL;
`;

type Column = { cid: number; name: string; type: string; notnull: number; dflt_value: string | null; pk: number };
type Index = { seq: number; name: string; unique: number; origin: string; partial: number };
type IndexColumn = { seqno: number; cid: number; name: string };
type ForeignKey = {
  id: number;
  seq: number;
  table: string;
  from: string;
  to: string;
  on_update: string;
  on_delete: string;
  match: string;
};
type SchemaEntry = { name: string; sql: string };
const normalizeSql = (value: string) => value.replaceAll('"', '').replace(/\s+/g, '').toLowerCase();
const columns = (sqlite: Database.Database, table: string) =>
  sqlite.prepare<[], Column>(`PRAGMA table_info("${table}")`).all();

const entrySql = (db: Database.Database, name: string): string =>
  db.prepare<[string], SchemaEntry>('SELECT sql FROM sqlite_master WHERE name = ?').get(name)?.sql ?? '';
function validateIndex(sqlite: Database.Database, reference: Database.Database, entry: Index): void {
  const indexColumns = (db: Database.Database) =>
    db.prepare<[], IndexColumn>(`PRAGMA index_info("${entry.name}")`).all();
  if (JSON.stringify(indexColumns(reference)) !== JSON.stringify(indexColumns(sqlite)))
    throw new Error(`Unsupported index columns: ${entry.name}`);
  if (!entry.partial) return;
  if (normalizeSql(entrySql(reference, entry.name)) !== normalizeSql(entrySql(sqlite, entry.name)))
    throw new Error(`Unsupported partial index: ${entry.name}`);
}
function validateIndexes(sqlite: Database.Database, reference: Database.Database, name: string): void {
  const indexes = (db: Database.Database) =>
    db
      .prepare<[], Index>(`PRAGMA index_list("${name}")`)
      .all()
      .sort((a, b) => a.name.localeCompare(b.name));
  const expected = indexes(reference);
  const metadata = (entries: Array<Index>) =>
    entries.map(({ name, unique, origin, partial }) => ({ name, unique, origin, partial }));
  if (JSON.stringify(metadata(indexes(sqlite))) !== JSON.stringify(metadata(expected)))
    throw new Error(`Unsupported database indexes: ${name}`);
  for (const entry of expected) validateIndex(sqlite, reference, entry);
}
function validateTable(sqlite: Database.Database, reference: Database.Database, { name, sql }: SchemaEntry): void {
  if (JSON.stringify(columns(sqlite, name)) !== JSON.stringify(columns(reference, name))) {
    throw new Error(
      `Unsupported database schema: ${name} columns differ from the two Ecto migrations. Validate a copy before adoption.`,
    );
  }
  const foreignKeys = (db: Database.Database) => db.prepare<[], ForeignKey>(`PRAGMA foreign_key_list("${name}")`).all();
  if (JSON.stringify(foreignKeys(sqlite)) !== JSON.stringify(foreignKeys(reference)))
    throw new Error(`Unsupported database foreign keys: ${name}`);
  validateIndexes(sqlite, reference, name);
  const actualSql = entrySql(sqlite, name);
  if (sql.includes('AUTOINCREMENT') && !actualSql.toUpperCase().includes('AUTOINCREMENT'))
    throw new Error(`Missing AUTOINCREMENT: ${name}`);
  if (name === 'settings' && !normalizeSql(actualSql).includes('check(id=1)'))
    throw new Error('Missing settings singleton constraint');
}
export function validateDatabase(sqlite: Database.Database): void {
  const reference = new Database(':memory:');
  try {
    reference.exec(schemaSql);
    const tables = reference
      .prepare<[], SchemaEntry>(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name != 'sqlite_sequence'",
      )
      .all();
    for (const table of tables) validateTable(sqlite, reference, table);
    if (sqlite.prepare<[], { table: string }>('PRAGMA foreign_key_check').all().length)
      throw new Error('Database contains foreign key violations; repair a copy before adoption');
    if (sqlite.prepare<[], { integrity_check: string }>('PRAGMA integrity_check').get()?.integrity_check !== 'ok')
      throw new Error('Database integrity check failed');
  } finally {
    reference.close();
  }
}

export function migrateLegacyAutomations(sqlite: Database.Database): void {
  if (!columns(sqlite, 'automations').some((column) => column.name === 'use_skill')) return;
  const standalone = sqlite
    .prepare<[], { count: number }>('SELECT count(*) AS count FROM automations WHERE agent_id IS NULL')
    .get();
  if (standalone?.count)
    throw new Error(
      'Assign an agent to or delete existing standalone automations before migrating. Use the legacy app on a backed-up database, then rerun scripts/adoptDatabase.ts.',
    );
  sqlite.transaction(() => {
    sqlite.exec(`ALTER TABLE automations ADD COLUMN session_id TEXT;
      UPDATE automations SET session_id = lower(hex(randomblob(6)));
      INSERT INTO remote_sessions (id,name,agent_id,source,status,inserted_at,updated_at)
      SELECT session_id,job_name,agent_id,'automation','idle',inserted_at,updated_at FROM automations;
      ALTER TABLE automations RENAME TO legacyAutomations;`);
    const statements = schemaSql
      .split(';')
      .filter((statement) => /^\s*CREATE (TABLE automations|(?:UNIQUE )?INDEX automations_)/.test(statement));
    const [table, ...indexes] = statements;
    if (!table) throw new Error('Automation schema definition missing');
    sqlite.exec(table);
    sqlite.exec(`INSERT INTO automations (id,agent_id,session_id,job_name,enabled,schedule,user_prompt,can_overlap,inserted_at,updated_at)
      SELECT id,agent_id,session_id,job_name,enabled,schedule,user_prompt,can_overlap,inserted_at,updated_at FROM legacyAutomations;
      DROP TABLE legacyAutomations;`);
    for (const index of indexes) sqlite.exec(index);
    validateDatabase(sqlite);
  })();
}

export function openDatabase(path: string, options: { onQuery?: QueryObserver } = {}) {
  const sqlite = new Database(path);
  try {
    sqlite.pragma('foreign_keys = ON');
    sqlite.pragma('busy_timeout = 5000');
    const tables = sqlite
      .prepare<[], { name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('schema_migrations','sqlite_sequence')",
      )
      .all();
    if (tables.length === 0) sqlite.transaction(() => sqlite.exec(schemaSql))();
    if (columns(sqlite, 'automations').some((column) => column.name === 'use_skill')) {
      const standalone = sqlite
        .prepare<[], { count: number }>('SELECT count(*) AS count FROM automations WHERE agent_id IS NULL')
        .get();
      if (standalone?.count)
        throw new Error(
          'Assign an agent to or delete existing standalone automations before migrating. Back up the database and rerun scripts/adoptDatabase.ts.',
        );
      throw new Error(
        'Legacy automations require migration. Run scripts/adoptDatabase.ts SOURCE COPY to preserve the original database.',
      );
    }
    validateDatabase(sqlite);
    sqlite.pragma('journal_mode = WAL');
    if (options.onQuery) observeQueries(sqlite, options.onQuery);
    return { db: drizzle(sqlite, { schema }), sqlite, close: () => sqlite.close() };
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

export type AppDatabase = ReturnType<typeof openDatabase>;
export function sqlTimestamp(date = new Date(), microseconds = true): string {
  const iso = date.toISOString();
  return microseconds ? iso.replace('T', ' ').replace('Z', '000') : iso.slice(0, 19).replace('T', ' ');
}
