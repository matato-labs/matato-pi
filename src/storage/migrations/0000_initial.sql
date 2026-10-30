CREATE TABLE `agents` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`avatar_ref` text,
	`instructions` text DEFAULT '' NOT NULL,
	`model` text,
	`thinking_level` text,
	`archived_at` text,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agents_name_index` ON `agents` (`name`);--> statement-breakpoint
CREATE INDEX `agents_archived_at_name_id_index` ON `agents` (`archived_at`,`name`,`id`);--> statement-breakpoint
CREATE TABLE `automations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`agent_id` integer NOT NULL,
	`session_id` text NOT NULL,
	`job_name` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`schedule` text NOT NULL,
	`user_prompt` text NOT NULL,
	`can_overlap` integer DEFAULT false NOT NULL,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`session_id`) REFERENCES `remote_sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `automations_job_name_index` ON `automations` (`job_name`);--> statement-breakpoint
CREATE INDEX `automations_agent_id_index` ON `automations` (`agent_id`);--> statement-breakpoint
CREATE INDEX `automations_session_id_index` ON `automations` (`session_id`);--> statement-breakpoint
CREATE TABLE `bot_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_id` text,
	`source_session_id` text NOT NULL,
	`recipient_id` integer NOT NULL,
	`session_id` text,
	`generation` text NOT NULL,
	`message` text NOT NULL,
	`thread_mode` text DEFAULT 'standing' NOT NULL,
	`status` text NOT NULL,
	`result` text,
	`started` integer DEFAULT false NOT NULL,
	`delivery_status` text DEFAULT 'disabled' NOT NULL,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `bot_messages_source_session_id_generation_index` ON `bot_messages` (`source_session_id`,`generation`);--> statement-breakpoint
CREATE INDEX `bot_messages_session_id_status_index` ON `bot_messages` (`session_id`,`status`);--> statement-breakpoint
CREATE INDEX `bot_messages_source_session_id_recipient_id_thread_mode_index` ON `bot_messages` (`source_session_id`,`recipient_id`,`thread_mode`);--> statement-breakpoint
CREATE INDEX `bot_messages_parent_id_index` ON `bot_messages` (`parent_id`);--> statement-breakpoint
CREATE INDEX `bot_messages_delivery_status_status_index` ON `bot_messages` (`delivery_status`,`status`);--> statement-breakpoint
CREATE TABLE `channel_bindings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`connection_id` integer NOT NULL,
	`channel_key` text NOT NULL,
	`guild_key` text DEFAULT '' NOT NULL,
	`thread_key` text DEFAULT '' NOT NULL,
	`scope_key` text NOT NULL,
	`session_id` text,
	`state` text DEFAULT 'active' NOT NULL,
	`epoch` integer DEFAULT 1 NOT NULL,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `channel_connections`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `channel_route` ON `channel_bindings` (`connection_id`,`channel_key`,`guild_key`,`thread_key`,`scope_key`) WHERE state = 'active';--> statement-breakpoint
CREATE INDEX `channel_bindings_session_id_index` ON `channel_bindings` (`session_id`);--> statement-breakpoint
CREATE TABLE `channel_connections` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`provider` text NOT NULL,
	`label` text NOT NULL,
	`secret_ref` text NOT NULL,
	`bot_id` text,
	`credential_fingerprint` text,
	`enabled` integer DEFAULT false NOT NULL,
	`mode` text NOT NULL,
	`state` text DEFAULT 'disconnected' NOT NULL,
	`last_error` text,
	`epoch` integer DEFAULT 1 NOT NULL,
	`cursor` text,
	`next_attempt_at` text,
	`agent_id` integer,
	`allowed_sender_ids` text DEFAULT '[]' NOT NULL,
	`allowed_destination_ids` text DEFAULT '[]' NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `channel_connections_provider_bot_id_index` ON `channel_connections` (`provider`,`bot_id`) WHERE state = 'connected';--> statement-breakpoint
CREATE TABLE `channel_deliveries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`connection_id` integer NOT NULL,
	`binding_id` integer,
	`source_key` text NOT NULL,
	`purpose` text NOT NULL,
	`connection_epoch` integer NOT NULL,
	`binding_epoch` integer,
	`destination` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`operation` text DEFAULT 'send' NOT NULL,
	`error` text,
	`parts` text DEFAULT '[]' NOT NULL,
	`current_part` integer DEFAULT 0 NOT NULL,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `channel_connections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`binding_id`) REFERENCES `channel_bindings`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `channel_deliveries_source_key_binding_id_index` ON `channel_deliveries` (`source_key`,`binding_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `channel_explicit_source` ON `channel_deliveries` (`source_key`) WHERE binding_id IS NULL;--> statement-breakpoint
CREATE TABLE `channel_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`connection_id` integer NOT NULL,
	`binding_id` integer,
	`event_key` text NOT NULL,
	`connection_epoch` integer NOT NULL,
	`binding_epoch` integer,
	`payload` text NOT NULL,
	`prepared_input` text,
	`media_artifacts` text DEFAULT ('{}') NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`turn_id` text,
	`admission_session_id` text,
	`interaction_ack_state` text,
	`error` text,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `channel_connections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`binding_id`) REFERENCES `channel_bindings`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `channel_events_connection_id_event_key_index` ON `channel_events` (`connection_id`,`event_key`);--> statement-breakpoint
CREATE TABLE `configuration` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `remote_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`session_file` text,
	`pi_session_id` text,
	`agent_id` integer NOT NULL,
	`pinned_at` text,
	`archived_at` text,
	`last_activity_at` text,
	`source` text DEFAULT 'web' NOT NULL,
	`status` text NOT NULL,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `remote_sessions_updated_at_index` ON `remote_sessions` (`updated_at`);--> statement-breakpoint
CREATE INDEX `remote_sessions_status_index` ON `remote_sessions` (`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `remote_sessions_session_file_index` ON `remote_sessions` (`session_file`);--> statement-breakpoint
CREATE UNIQUE INDEX `remote_sessions_agent_id_index` ON `remote_sessions` (`agent_id`);--> statement-breakpoint
CREATE INDEX `remote_sessions_agent_id_archived_at_pinned_at_last_activity_at_id_index` ON `remote_sessions` (`agent_id`,`archived_at`,`pinned_at`,`last_activity_at`,`id`);--> statement-breakpoint
CREATE TABLE `secrets` (
	`key` text PRIMARY KEY NOT NULL,
	`ciphertext` blob NOT NULL,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `session_turns` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`source_key` text NOT NULL,
	`source_kind` text NOT NULL,
	`input` text NOT NULL,
	`status` text NOT NULL,
	`result` text,
	`response` text,
	`error` text,
	`started_at` text,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `remote_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_turns_source_key_index` ON `session_turns` (`source_key`);--> statement-breakpoint
CREATE INDEX `session_turns_status_inserted_at_index` ON `session_turns` (`status`,`inserted_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `session_turns_admitted` ON `session_turns` (`session_id`) WHERE status IN ('dispatching', 'running', 'waiting', 'uncertain');--> statement-breakpoint
CREATE TABLE `settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`model` text,
	`thinking_level` text DEFAULT 'off' NOT NULL,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "settings_singleton" CHECK("settings"."id" = 1)
);
