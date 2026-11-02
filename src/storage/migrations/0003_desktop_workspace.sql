CREATE TABLE `desktop_workspace` (
	`id` integer PRIMARY KEY NOT NULL,
	`active_id` text DEFAULT 'local' NOT NULL,
	CONSTRAINT "desktop_workspace_singleton" CHECK("desktop_workspace"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `desktop_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`origin` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
