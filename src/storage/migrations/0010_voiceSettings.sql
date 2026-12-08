ALTER TABLE `settings` ADD `stt_provider` text DEFAULT 'groq' NOT NULL;--> statement-breakpoint
ALTER TABLE `settings` ADD `tts_provider` text DEFAULT 'openai' NOT NULL;