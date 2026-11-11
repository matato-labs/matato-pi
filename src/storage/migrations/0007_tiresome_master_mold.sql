CREATE TABLE `subscription_events` (
	`sequence` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`subscription_id` text NOT NULL,
	`event_id` text NOT NULL,
	`content` text NOT NULL,
	`input` text NOT NULL,
	`source_key` text NOT NULL,
	`turn_id` text,
	`turn_status` text,
	`resolved` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`subscription_id`) REFERENCES `subscriptions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `subscription_events_identity_index` ON `subscription_events` (`subscription_id`,`event_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `subscription_events_source_key_index` ON `subscription_events` (`source_key`);--> statement-breakpoint
CREATE TABLE `subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` integer NOT NULL,
	`script_path` text NOT NULL,
	`artifact` text NOT NULL,
	`config` text,
	`generation` integer NOT NULL,
	`enabled` integer NOT NULL,
	`status` text NOT NULL,
	`error` text,
	`checkpoint` text,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `subscriptions_agent_id_index` ON `subscriptions` (`agent_id`);