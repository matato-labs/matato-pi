CREATE TABLE `agent_deletion_files` (
	`original` text PRIMARY KEY NOT NULL,
	`staged` text NOT NULL,
	`agent_id` integer NOT NULL,
	`source` text NOT NULL
);
