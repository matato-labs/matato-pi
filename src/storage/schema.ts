import { sql } from 'drizzle-orm';
import type { ThinkingLevel } from '../domain/settings/index.js';
import {
  blob,
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

// Timestamps use ISO UTC strings; adapters decode JSON domain payloads.
const timestamps = () => ({
  inserted_at: text('inserted_at').notNull(),
  updated_at: text('updated_at').notNull(),
});
const id = () => integer('id').primaryKey({ autoIncrement: true });

export const settings = sqliteTable(
  'settings',
  {
    id: integer('id').primaryKey(),
    model: text('model'),
    thinking_level: text('thinking_level').$type<ThinkingLevel>().notNull().default('off'),
    timezone: text('timezone').notNull().default('Europe/Berlin'),
    ...timestamps(),
  },
  (table) => [check('settings_singleton', sql`${table.id} = 1`)],
);

export const desktopWorkspace = sqliteTable(
  'desktop_workspace',
  {
    id: integer('id').primaryKey(),
    activeId: text('active_id').notNull().default('local'),
  },
  (table) => [check('desktop_workspace_singleton', sql`${table.id} = 1`)],
);

export const desktopConnections = sqliteTable('desktop_connections', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  origin: text('origin').notNull(),
  created_at: text('created_at').notNull(),
  updated_at: text('updated_at').notNull(),
});

export const configuration = sqliteTable('configuration', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  ...timestamps(),
});
export const secrets = sqliteTable('secrets', {
  key: text('key').primaryKey(),
  ciphertext: blob('ciphertext', { mode: 'buffer' }).notNull(),
  ...timestamps(),
});
export const botGroups = sqliteTable(
  'bot_groups',
  {
    id: id(),
    name: text('name').notNull(),
  },
  (table) => [uniqueIndex('bot_groups_name_index').on(sql`lower(${table.name})`)],
);

export const agents = sqliteTable(
  'agents',
  {
    id: id(),
    name: text('name').notNull(),
    avatar_ref: text('avatar_ref'),
    bot_group_id: integer('bot_group_id').references(() => botGroups.id, { onDelete: 'restrict' }),
    is_main: integer('is_main', { mode: 'boolean' }).notNull().default(false),
    instructions: text('instructions').notNull().default(''),
    model: text('model'),
    thinking_level: text('thinking_level').$type<ThinkingLevel>(),
    archived_at: text('archived_at'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('agents_name_index').on(table.name),
    index('agents_archived_at_name_id_index').on(table.archived_at, table.name, table.id),
  ],
);
export const remoteSessions = sqliteTable(
  'remote_sessions',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    session_file: text('session_file'),
    pi_session_id: text('pi_session_id'),
    agent_id: integer('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'restrict' }),
    pinned_at: text('pinned_at'),
    archived_at: text('archived_at'),
    last_activity_at: text('last_activity_at'),
    source: text('source').notNull().default('web'),
    status: text('status').notNull(),
    ...timestamps(),
  },
  (table) => [
    index('remote_sessions_updated_at_index').on(table.updated_at),
    index('remote_sessions_status_index').on(table.status),
    uniqueIndex('remote_sessions_session_file_index').on(table.session_file),
    uniqueIndex('remote_sessions_agent_id_index').on(table.agent_id),
    index('remote_sessions_agent_id_archived_at_pinned_at_last_activity_at_id_index').on(
      table.agent_id,
      table.archived_at,
      table.pinned_at,
      table.last_activity_at,
      table.id,
    ),
  ],
);
export const automations = sqliteTable(
  'automations',
  {
    id: id(),
    agent_id: integer('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'restrict' }),
    session_id: text('session_id')
      .notNull()
      .references(() => remoteSessions.id),
    job_name: text('job_name').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    schedule: text('schedule').notNull(),
    user_prompt: text('user_prompt').notNull(),
    can_overlap: integer('can_overlap', { mode: 'boolean' }).notNull().default(false),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('automations_job_name_index').on(table.job_name),
    index('automations_agent_id_index').on(table.agent_id),
    index('automations_session_id_index').on(table.session_id),
  ],
);
export const botMessages = sqliteTable(
  'bot_messages',
  {
    id: text('id').primaryKey(),
    parent_id: text('parent_id'),
    source_session_id: text('source_session_id').notNull(),
    recipient_id: integer('recipient_id').notNull(),
    session_id: text('session_id'),
    generation: text('generation').notNull(),
    message: text('message').notNull(),
    thread_mode: text('thread_mode').notNull().default('standing'),
    status: text('status').notNull(),
    result: text('result'),
    started: integer('started', { mode: 'boolean' }).notNull().default(false),
    delivery_status: text('delivery_status').notNull().default('disabled'),
    ...timestamps(),
  },
  (table) => [
    index('bot_messages_source_session_id_generation_index').on(
      table.source_session_id,
      table.generation,
    ),
    index('bot_messages_session_id_status_index').on(table.session_id, table.status),
    index('bot_messages_source_session_id_recipient_id_thread_mode_index').on(
      table.source_session_id,
      table.recipient_id,
      table.thread_mode,
    ),
    index('bot_messages_parent_id_index').on(table.parent_id),
    index('bot_messages_delivery_status_status_index').on(table.delivery_status, table.status),
  ],
);
export const sessionTurns = sqliteTable(
  'session_turns',
  {
    id: text('id').primaryKey(),
    session_id: text('session_id')
      .notNull()
      .references(() => remoteSessions.id, { onDelete: 'cascade' }),
    source_key: text('source_key').notNull(),
    source_kind: text('source_kind').notNull(),
    input: text('input').notNull(),
    status: text('status').notNull(),
    result: text('result'),
    response: text('response'),
    error: text('error'),
    started_at: text('started_at'),
    read_at: text('read_at'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('session_turns_source_key_index').on(table.source_key),
    index('session_turns_status_inserted_at_index').on(table.status, table.inserted_at),
    uniqueIndex('session_turns_admitted')
      .on(table.session_id)
      .where(sql`status IN ('dispatching', 'running', 'waiting', 'uncertain')`),
  ],
);
export const groups = sqliteTable('groups', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  archived_at: text('archived_at'),
  ...timestamps(),
});

export const groupMembers = sqliteTable(
  'group_members',
  {
    group_id: text('group_id')
      .notNull()
      .references(() => groups.id),
    agent_id: integer('agent_id')
      .notNull()
      .references(() => agents.id),
    position: integer('position').notNull(),
  },
  (table) => [uniqueIndex('group_members_group_agent').on(table.group_id, table.agent_id)],
);

export const groupMessages = sqliteTable(
  'group_messages',
  {
    id: text('id').primaryKey(),
    group_id: text('group_id')
      .notNull()
      .references(() => groups.id),
    sequence: integer('sequence').notNull(),
    role: text('role').notNull(),
    agent_id: integer('agent_id').references(() => agents.id),
    author_name: text('author_name').notNull(),
    text: text('text').notNull(),
    reply_to_id: text('reply_to_id'),
    inserted_at: text('inserted_at').notNull(),
  },
  (table) => [uniqueIndex('group_messages_group_sequence').on(table.group_id, table.sequence)],
);

export const groupRequests = sqliteTable(
  'group_requests',
  {
    group_id: text('group_id')
      .notNull()
      .references(() => groups.id),
    request_key: text('request_key').notNull(),
    message_id: text('message_id')
      .notNull()
      .references(() => groupMessages.id),
    message: text('message').notNull(),
    recipient_ids: text('recipient_ids').notNull(),
  },
  (table) => [uniqueIndex('group_requests_group_key').on(table.group_id, table.request_key)],
);

export const groupJobs = sqliteTable(
  'group_jobs',
  {
    id: text('id').primaryKey(),
    group_id: text('group_id')
      .notNull()
      .references(() => groups.id),
    position: integer('position').notNull(),
    message_id: text('message_id')
      .notNull()
      .references(() => groupMessages.id),
    agent_id: integer('agent_id')
      .notNull()
      .references(() => agents.id),
    agent_name: text('agent_name').notNull(),
    turn_id: text('turn_id').references(() => sessionTurns.id),
    session_id: text('session_id').references(() => remoteSessions.id),
    prepared_input: text('prepared_input'),
    status: text('status').notNull(),
    error: text('error'),
  },
  (table) => [
    uniqueIndex('group_jobs_group_position').on(table.group_id, table.position),
    uniqueIndex('group_jobs_message_agent').on(table.message_id, table.agent_id),
    uniqueIndex('group_jobs_one_active')
      .on(table.group_id)
      .where(sql`status IN ('running', 'waiting', 'uncertain')`),
  ],
);

export const channelConnections = sqliteTable(
  'channel_connections',
  {
    id: id(),
    provider: text('provider').notNull(),
    label: text('label').notNull(),
    secret_ref: text('secret_ref').notNull(),
    bot_id: text('bot_id'),
    credential_fingerprint: text('credential_fingerprint'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
    mode: text('mode').notNull(),
    state: text('state').notNull().default('disconnected'),
    last_error: text('last_error'),
    epoch: integer('epoch').notNull().default(1),
    cursor: text('cursor'),
    next_attempt_at: text('next_attempt_at'),
    agent_id: integer('agent_id').references(() => agents.id),
    allowed_sender_ids: text('allowed_sender_ids').notNull().default('[]'),
    allowed_destination_ids: text('allowed_destination_ids').notNull().default('[]'),
    config: text('config').notNull().default('{}'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('channel_connections_provider_bot_id_index')
      .on(table.provider, table.bot_id)
      .where(sql`state = 'connected'`),
  ],
);
export const channelBindings = sqliteTable(
  'channel_bindings',
  {
    id: id(),
    connection_id: integer('connection_id')
      .notNull()
      .references(() => channelConnections.id),
    channel_key: text('channel_key').notNull(),
    guild_key: text('guild_key').notNull().default(''),
    thread_key: text('thread_key').notNull().default(''),
    scope_key: text('scope_key').notNull(),
    session_id: text('session_id'),
    state: text('state').notNull().default('active'),
    epoch: integer('epoch').notNull().default(1),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('channel_route')
      .on(
        table.connection_id,
        table.channel_key,
        table.guild_key,
        table.thread_key,
        table.scope_key,
      )
      .where(sql`state = 'active'`),
    index('channel_bindings_session_id_index').on(table.session_id),
  ],
);
export const channelEvents = sqliteTable(
  'channel_events',
  {
    id: id(),
    connection_id: integer('connection_id')
      .notNull()
      .references(() => channelConnections.id),
    binding_id: integer('binding_id').references(() => channelBindings.id),
    event_key: text('event_key').notNull(),
    connection_epoch: integer('connection_epoch').notNull(),
    binding_epoch: integer('binding_epoch'),
    payload: text('payload').notNull(),
    prepared_input: text('prepared_input'),
    media_artifacts: text('media_artifacts')
      .notNull()
      .default(sql`('{}')`),
    state: text('state').notNull().default('pending'),
    turn_id: text('turn_id'),
    admission_session_id: text('admission_session_id'),
    interaction_ack_state: text('interaction_ack_state'),
    error: text('error'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('channel_events_connection_id_event_key_index').on(
      table.connection_id,
      table.event_key,
    ),
  ],
);
export const channelDeliveries = sqliteTable(
  'channel_deliveries',
  {
    id: id(),
    connection_id: integer('connection_id')
      .notNull()
      .references(() => channelConnections.id),
    binding_id: integer('binding_id').references(() => channelBindings.id),
    source_key: text('source_key').notNull(),
    purpose: text('purpose').notNull(),
    connection_epoch: integer('connection_epoch').notNull(),
    binding_epoch: integer('binding_epoch'),
    destination: text('destination').notNull(),
    state: text('state').notNull().default('pending'),
    operation: text('operation').notNull().default('send'),
    error: text('error'),
    parts: text('parts').notNull().default('[]'),
    current_part: integer('current_part').notNull().default(0),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('channel_deliveries_source_key_binding_id_index').on(
      table.source_key,
      table.binding_id,
    ),
    uniqueIndex('channel_explicit_source')
      .on(table.source_key)
      .where(sql`binding_id IS NULL`),
  ],
);
