CREATE TABLE `__new_desktop_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`origin` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_desktop_connections` (`id`, `name`, `origin`, `created_at`, `updated_at`)
SELECT `id`, `name`, `origin`,
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM `desktop_connections`;
--> statement-breakpoint
DROP TABLE `desktop_connections`;
--> statement-breakpoint
ALTER TABLE `__new_desktop_connections` RENAME TO `desktop_connections`;