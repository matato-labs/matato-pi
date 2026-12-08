-- Only early voice checkouts have provider columns. Copy the shared settings
-- columns so both versions converge without first adding obsolete columns.
CREATE TABLE `__new_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`model` text,
	`thinking_level` text DEFAULT 'off' NOT NULL,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`timezone` text DEFAULT 'Europe/Berlin' NOT NULL,
	CONSTRAINT `settings_singleton` CHECK (`id` = 1)
);--> statement-breakpoint
INSERT INTO `__new_settings` (`id`, `model`, `thinking_level`, `inserted_at`, `updated_at`, `timezone`)
SELECT `id`, `model`, `thinking_level`, `inserted_at`, `updated_at`, `timezone` FROM `settings`;--> statement-breakpoint
DROP TABLE `settings`;--> statement-breakpoint
ALTER TABLE `__new_settings` RENAME TO `settings`;
