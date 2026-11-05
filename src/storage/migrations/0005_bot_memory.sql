CREATE TABLE `bot_memory` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` integer NOT NULL,
	`source_session_id` text NOT NULL,
	`scope` text NOT NULL,
	`text` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`source_session_id`) REFERENCES `remote_sessions`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "bot_memory_scope" CHECK("bot_memory"."scope" IN ('private', 'global')),
	CONSTRAINT "bot_memory_revision" CHECK("bot_memory"."revision" > 0 AND typeof("bot_memory"."revision") = 'integer')
);
--> statement-breakpoint
CREATE INDEX `bot_memory_scope_agent_updated_id_index` ON `bot_memory` (`scope`,`agent_id`,`updated_at`,`id`);