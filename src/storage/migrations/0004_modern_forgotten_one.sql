CREATE TABLE `desktop_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`origin` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `desktop_connections` (`id`, `name`, `origin`)
SELECT json_extract(connection.value, '$.id'),
       json_extract(connection.value, '$.name'),
       json_extract(connection.value, '$.origin')
FROM `desktop_workspace`, json_each(`desktop_workspace`.`remotes`) AS connection;
--> statement-breakpoint
ALTER TABLE `desktop_workspace` DROP COLUMN `remotes`;