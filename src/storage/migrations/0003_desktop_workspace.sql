CREATE TABLE `desktop_workspace` (
	`id` integer PRIMARY KEY NOT NULL,
	`active_id` text DEFAULT 'local' NOT NULL,
	`remotes` text NOT NULL,
	CONSTRAINT "desktop_workspace_singleton" CHECK("desktop_workspace"."id" = 1)
);
