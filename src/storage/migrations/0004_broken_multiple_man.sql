CREATE TABLE `bot_groups` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bot_groups_name_index` ON `bot_groups` (lower("name"));--> statement-breakpoint
ALTER TABLE `agents` ADD `bot_group_id` integer REFERENCES bot_groups(id);--> statement-breakpoint
ALTER TABLE `agents` ADD `is_main` integer DEFAULT false NOT NULL;