CREATE TABLE `webhooks` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` integer NOT NULL,
	`session_id` text NOT NULL,
	`name` text NOT NULL,
	`instructions` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`token_hash` text NOT NULL,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`session_id`) REFERENCES `remote_sessions`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `webhooks_agent_id_index` ON `webhooks` (`agent_id`);