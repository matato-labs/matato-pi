CREATE TABLE `secret_metadata` (
	`key` text PRIMARY KEY NOT NULL,
	`inserted_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
DROP TABLE `secrets`;