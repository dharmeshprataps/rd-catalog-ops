CREATE TABLE `instagram_captured_posts` (
	`id` text PRIMARY KEY NOT NULL,
	`shop_id` text NOT NULL,
	`job_id` text NOT NULL,
	`source_post_id` text NOT NULL,
	`source_url` text NOT NULL,
	`position` integer NOT NULL,
	`caption` text DEFAULT '' NOT NULL,
	`photo_media_ids_json` text DEFAULT '[]' NOT NULL,
	`video_media_id` text,
	`input_hash` text NOT NULL,
	`captured_at` text NOT NULL,
	FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`job_id`) REFERENCES `instagram_import_jobs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`video_media_id`) REFERENCES `media`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `instagram_capture_source_idx` ON `instagram_captured_posts` (`job_id`,`source_post_id`);--> statement-breakpoint
CREATE INDEX `instagram_capture_shop_idx` ON `instagram_captured_posts` (`shop_id`,`captured_at`);