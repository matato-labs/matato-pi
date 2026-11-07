DROP INDEX `agents_archived_at_name_id_index`;--> statement-breakpoint
DROP INDEX `agents_name_index`;--> statement-breakpoint
ALTER TABLE `agents` ADD `deleted_at` text;--> statement-breakpoint
CREATE INDEX `agents_deleted_at_name_id_index` ON `agents` (`deleted_at`,`name`,`id`);--> statement-breakpoint
CREATE INDEX `agents_deleted_at_archived_at_name_id_index` ON `agents` (`deleted_at`,`archived_at`,`name`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agents_name_index` ON `agents` (`name`) WHERE "agents"."deleted_at" IS NULL;