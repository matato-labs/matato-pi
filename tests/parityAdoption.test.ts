import Database from 'better-sqlite3';
import { cpSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { adoptDatabase } from '../scripts/adoptDatabase.js';
import type { Session } from '../src/domain/sessions/index.js';
import { openDatabase } from '../src/storage/database.js';
import { createEncryption } from '../src/storage/encryption.js';
import { createTranscripts } from '../src/storage/transcripts.js';
import { temporaryDirectory } from './storageFixtures.js';

const schema = readFileSync(new URL('./storageSchema.sql', import.meta.url), 'utf8');
const secret: { name: string; keyBase64: string; ciphertext: string; plaintext: string } = JSON.parse(
  readFileSync(new URL('./fixtures/legacyCiphertext.json', import.meta.url), 'utf8'),
);
type Cell = string | number | Buffer | null;
type Row = Record<string, Cell>;
const timestamp = '2026-03-28 09:00:00.123000';
const mediaId = 'm'.repeat(32);
const message = {
  role: 'assistant',
  content: [{ type: 'text', text: 'Retained synthetic answer' }],
  stopReason: 'stop',
};

function insert(db: Database.Database, table: string, fields: Row): void {
  const row = { ...fields, inserted_at: timestamp, updated_at: timestamp };
  const columns = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(
    ...Object.values(row),
  );
}
function session(root: string): Session {
  return {
    id: 'history00001',
    name: 'Retained history',
    session_file: join(root, 'sessions', 'history.jsonl'),
    pi_session_id: 'syntheticPiIdentity',
    agent_id: 1,
    source: 'web',
    status: 'stopped',
    pinned_at: null,
    archived_at: null,
    last_activity_at: null,
    created_at: timestamp,
    updated_at: timestamp,
  };
}
function seedCore(db: Database.Database, root: string): void {
  insert(db, 'settings', { id: 1, model: null });
  insert(db, 'configuration', { key: 'preserve', value: '{"nested":[1,null,"fixture"]}' });
  insert(db, 'secrets', { key: secret.name, ciphertext: Buffer.from(secret.ciphertext) });
  insert(db, 'administrators', {
    id: 1,
    email: 'fixture@example.invalid',
    password_hash: Buffer.from([1, 2]),
    password_salt: Buffer.from([3, 4]),
  });
  db.prepare("INSERT INTO account_tokens (administrator_id,token_hash,kind,inserted_at) VALUES (1,?,'api',?)").run(
    Buffer.from([5, 6]),
    timestamp,
  );
  insert(db, 'agents', { id: 1, name: 'Adoption fixture', instructions: 'Retain whitespace\n' });
  insert(db, 'remote_sessions', {
    id: session(root).id,
    name: 'Retained history',
    session_file: session(root).session_file,
    pi_session_id: 'syntheticPiIdentity',
    agent_id: 1,
    status: 'stopped',
  });
  insert(db, 'automations', {
    id: 37,
    agent_id: 1,
    session_id: session(root).id,
    job_name: 'disabledFixture',
    enabled: 0,
    schedule: '0 9 * * *',
    user_prompt: 'Never run',
  });
  insert(db, 'session_turns', {
    id: 'turnFixture',
    session_id: session(root).id,
    source_key: 'fixture:turn',
    source_kind: 'web',
    input: '{"message":"Retain"}',
    status: 'completed',
    result: JSON.stringify(message),
  });
  insert(db, 'bot_messages', {
    id: 'botFixture',
    source_session_id: session(root).id,
    recipient_id: 1,
    generation: 'generationFixture',
    message: 'Preserve receipt',
    status: 'completed',
    result: JSON.stringify(message),
  });
}
function seedChannels(db: Database.Database): void {
  insert(db, 'channel_connections', {
    id: 1,
    provider: 'telegram',
    label: 'Offline',
    secret_ref: secret.name,
    mode: 'polling',
  });
  insert(db, 'channel_bindings', {
    id: 1,
    connection_id: 1,
    channel_key: '42',
    scope_key: 'sender:7',
    state: 'retired',
  });
  insert(db, 'channel_events', {
    id: 1,
    connection_id: 1,
    binding_id: 1,
    event_key: 'eventFixture',
    connection_epoch: 1,
    payload: '{"text":"Retained"}',
    state: 'completed',
    media_artifacts: JSON.stringify({ [mediaId]: true }),
  });
  insert(db, 'channel_deliveries', {
    id: 1,
    connection_id: 1,
    binding_id: 1,
    source_key: 'deliveryFixture',
    purpose: 'reply',
    connection_epoch: 1,
    destination: '{"channel_key":"42"}',
    state: 'sent',
    parts: '[{"text":"Retained","attempts":[{"state":"sent"}]}]',
  });
}
function legacyAutomations(db: Database.Database): void {
  db.exec(`DROP TABLE automations;
    CREATE TABLE automations (id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id INTEGER REFERENCES agents(id),
      job_name TEXT NOT NULL, enabled INTEGER NOT NULL, schedule TEXT NOT NULL, user_prompt TEXT NOT NULL,
      can_overlap INTEGER NOT NULL, use_skill INTEGER NOT NULL, model TEXT, inserted_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE UNIQUE INDEX automations_job_name_index ON automations(job_name);`);
  insert(db, 'automations', {
    id: 37,
    agent_id: 1,
    job_name: 'disabledFixture',
    enabled: 0,
    schedule: '0 9 * * *',
    user_prompt: 'Never run',
    can_overlap: 0,
    use_skill: 1,
    model: 'legacyOnlyModel',
  });
}
function snapshot(db: Database.Database) {
  const tables = db
    .prepare<[], { name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .all();
  const counts = Object.fromEntries(
    tables.map(({ name }) => [
      name,
      db.prepare<[], { count: number }>(`SELECT count(*) AS count FROM "${name}"`).get()!.count,
    ]),
  );
  const rows = Object.fromEntries(
    tables.map(({ name }) => [name, db.prepare<[], Row>(`SELECT * FROM "${name}" ORDER BY rowid`).all()]),
  );
  expect(db.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }]);
  expect(db.pragma('foreign_key_check')).toEqual([]);
  return { counts, rows };
}
function assets(root: string): void {
  mkdirSync(join(root, 'sessions'), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, 'channelMedia'), { mode: 0o700 });
  writeFileSync(join(root, 'secretsKey'), Buffer.from(secret.keyBase64, 'base64'), { mode: 0o600 });
  const entries = [
    { type: 'session', version: 3, id: 'syntheticPiIdentity', timestamp: '2026-03-28T09:00:00.123Z', cwd: root },
    { type: 'message', id: 'answer', parentId: null, message },
  ];
  writeFileSync(session(root).session_file!, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n', {
    mode: 0o600,
  });
  writeFileSync(join(root, 'channelMedia', mediaId), Buffer.from([0, 255, 12, 34]), { mode: 0o600 });
}
function assertAssets(root: string, db: Database.Database): void {
  const key = readFileSync(join(root, 'secretsKey'));
  const encrypted = db.prepare<[], { ciphertext: Buffer }>('SELECT ciphertext FROM secrets').get()!;
  expect(createEncryption(key).decrypt(secret.name, encrypted.ciphertext)).toBe(secret.plaintext);
  expect(
    createTranscripts({ sessionRoot: join(root, 'sessions'), storageRoot: root }).read(session(root)).messages,
  ).toEqual([message]);
  expect(readFileSync(join(root, 'channelMedia', mediaId))).toEqual(Buffer.from([0, 255, 12, 34]));
  expect(statSync(join(root, 'secretsKey')).mode & 0o777).toBe(0o600);
}

for (const legacy of [false, true]) {
  test(`all-table WAL backup, copied assets and usable rollback (${legacy ? 'pre-agent migration' : 'final Ecto schema'})`, async () => {
    const root = temporaryDirectory();
    const sourceRoot = join(root, 'original');
    const rollback = join(root, 'rollback');
    assets(sourceRoot);
    mkdirSync(rollback, { mode: 0o700 });
    const source = join(sourceRoot, 'database.sqlite3');
    const db = new Database(source);
    try {
      db.pragma('journal_mode = WAL');
      db.pragma('wal_autocheckpoint = 0');
      db.pragma('foreign_keys = ON');
      db.exec(schema);
      db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, inserted_at TEXT)');
      db.exec("INSERT INTO schema_migrations VALUES (20260412000000,'2026-03-28 09:00:00')");
      seedCore(db, sourceRoot);
      seedChannels(db);
      if (legacy) legacyAutomations(db);
      const before = snapshot(db);
      expect(Object.keys(before.counts)).toHaveLength(16);
      expect(Object.values(before.counts).every((count) => count > 0)).toBe(true);
      expect(statSync(`${source}-wal`).size).toBeGreaterThan(0);
      // Follow the CLI's separate-assets backup requirement; no automatic asset copy is claimed.
      await db.backup(join(rollback, 'database.sqlite3'));
      for (const name of ['sessions', 'channelMedia', 'secretsKey'])
        cpSync(join(sourceRoot, name), join(rollback, name), { recursive: true });
      const target = join(root, 'adopted.sqlite3');
      await adoptDatabase(source, target);
      const adopted = openDatabase(target);
      try {
        const after = snapshot(adopted.sqlite);
        expect(after.counts).toEqual({
          ...before.counts,
          remote_sessions: before.counts.remote_sessions! + Number(legacy),
        });
        for (const table of Object.keys(before.rows).filter(
          (name) => !legacy || !['automations', 'remote_sessions', 'sqlite_sequence'].includes(name),
        )) {
          expect(after.rows[table], table).toEqual(before.rows[table]);
        }
        assertAssets(sourceRoot, adopted.sqlite);
        adopted.sqlite.exec('UPDATE configuration SET value = \'{"replacementOnly":true}\'');
      } finally {
        adopted.close();
      }
      expect(statSync(target).mode & 0o777).toBe(0o600);
      expect(snapshot(db)).toEqual(before);
      db.close();
      // Remove the originals, not merely read an untouched source: restore absolute-path assets in place.
      rmSync(sourceRoot, { recursive: true });
      cpSync(rollback, sourceRoot, { recursive: true });
      const restored = new Database(source, { readonly: true, fileMustExist: true });
      try {
        expect(snapshot(restored)).toEqual(before);
        assertAssets(sourceRoot, restored);
      } finally {
        restored.close();
      }
    } finally {
      if (db.open) db.close();
    }
  });
}
