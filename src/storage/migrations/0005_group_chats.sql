CREATE TABLE `group_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`group_id` text NOT NULL,
	`position` integer NOT NULL,
	`message_id` text NOT NULL,
	`agent_id` integer NOT NULL,
	`agent_name` text NOT NULL,
	`turn_id` text,
	`session_id` text,
	`prepared_input` text,
	`status` text NOT NULL,
	`error` text,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`message_id`) REFERENCES `group_messages`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`turn_id`) REFERENCES `session_turns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`session_id`) REFERENCES `remote_sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `group_jobs_group_position` ON `group_jobs` (`group_id`,`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `group_jobs_message_agent` ON `group_jobs` (`message_id`,`agent_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `group_jobs_one_active` ON `group_jobs` (`group_id`) WHERE status IN ('running', 'waiting', 'uncertain');--> statement-breakpoint
CREATE TABLE `group_members` (
	`group_id` text NOT NULL,
	`agent_id` integer NOT NULL,
	`position` integer NOT NULL,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `group_members_group_agent` ON `group_members` (`group_id`,`agent_id`);--> statement-breakpoint
CREATE TABLE `group_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`group_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`role` text NOT NULL,
	`agent_id` integer,
	`author_name` text NOT NULL,
	`text` text NOT NULL,
	`reply_to_id` text,
	`inserted_at` text NOT NULL,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `group_messages_group_sequence` ON `group_messages` (`group_id`,`sequence`);--> statement-breakpoint
CREATE TABLE `group_requests` (
	`group_id` text NOT NULL,
	`request_key` text NOT NULL,
	`message_id` text NOT NULL,
	`message` text NOT NULL,
	`recipient_ids` text NOT NULL,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`message_id`) REFERENCES `group_messages`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `group_requests_group_key` ON `group_requests` (`group_id`,`request_key`);--> statement-breakpoint
CREATE TABLE `groups` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`archived_at` text,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL
);
