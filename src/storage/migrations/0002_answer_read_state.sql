ALTER TABLE `session_turns` ADD `read_at` text;--> statement-breakpoint
UPDATE `session_turns` SET `read_at` = `updated_at` WHERE `status` = 'completed' AND `result` IS NOT NULL;