CREATE TABLE `instagram_import_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`asset_key` text NOT NULL,
	`media_id` text NOT NULL,
	`content_hash` text NOT NULL,
	`ready` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `instagram_import_jobs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`media_id`) REFERENCES `media`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `instagram_asset_key_idx` ON `instagram_import_assets` (`job_id`,`asset_key`);--> statement-breakpoint
CREATE INDEX `instagram_assets_job_idx` ON `instagram_import_assets` (`job_id`);--> statement-breakpoint
CREATE TABLE `instagram_import_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`shop_id` text NOT NULL,
	`user_id` text NOT NULL,
	`request_id` text NOT NULL,
	`input_hash` text NOT NULL,
	`profile_url` text NOT NULL,
	`profile_handle` text NOT NULL,
	`post_limit` integer NOT NULL,
	`status` text NOT NULL,
	`claim_token` text,
	`collected` integer DEFAULT 0 NOT NULL,
	`analyzed` integer DEFAULT 0 NOT NULL,
	`total` integer DEFAULT 0 NOT NULL,
	`created_count` integer DEFAULT 0 NOT NULL,
	`reused_count` integer DEFAULT 0 NOT NULL,
	`next_index` integer DEFAULT 0 NOT NULL,
	`result_hash` text,
	`apply_lock` text,
	`apply_lock_at` integer,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `instagram_request_idx` ON `instagram_import_jobs` (`user_id`,`request_id`);--> statement-breakpoint
CREATE INDEX `instagram_queue_idx` ON `instagram_import_jobs` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `instagram_shop_idx` ON `instagram_import_jobs` (`shop_id`,`created_at`);