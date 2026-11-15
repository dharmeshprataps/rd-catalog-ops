CREATE TABLE `bridge_state` (
	`id` text PRIMARY KEY NOT NULL,
	`heartbeat` integer NOT NULL,
	`available` integer NOT NULL,
	`reason` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `media` (
	`id` text PRIMARY KEY NOT NULL,
	`shop_id` text NOT NULL,
	`object_key` text NOT NULL,
	`mime_type` text NOT NULL,
	`byte_size` integer NOT NULL,
	`kind` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `media_object_key_unique` ON `media` (`object_key`);--> statement-breakpoint
CREATE INDEX `media_shop_idx` ON `media` (`shop_id`);--> statement-breakpoint
CREATE TABLE `products` (
	`id` text PRIMARY KEY NOT NULL,
	`shop_id` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`price` text DEFAULT '' NOT NULL,
	`sizes_json` text DEFAULT '[]' NOT NULL,
	`fabric` text DEFAULT '' NOT NULL,
	`work` text DEFAULT '' NOT NULL,
	`availability` text DEFAULT '' NOT NULL,
	`colour` text DEFAULT '' NOT NULL,
	`category` text DEFAULT '' NOT NULL,
	`reel_url` text DEFAULT '' NOT NULL,
	`photo_media_id` text,
	`video_media_id` text,
	`facts_confirmed` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`photo_media_id`) REFERENCES `media`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`video_media_id`) REFERENCES `media`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `products_shop_status_idx` ON `products` (`shop_id`,`status`);--> statement-breakpoint
CREATE TABLE `shops` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_user_id` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`instagram_handle` text DEFAULT '' NOT NULL,
	`whatsapp_number` text DEFAULT '' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shops_owner_user_id_unique` ON `shops` (`owner_user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `shops_slug_unique` ON `shops` (`slug`);--> statement-breakpoint
CREATE TABLE `tryon_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`shop_id` text NOT NULL,
	`user_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`input_hash` text NOT NULL,
	`source_media_id` text NOT NULL,
	`product_snapshot` text NOT NULL,
	`input_key` text,
	`status` text NOT NULL,
	`result_key` text,
	`result_mime` text,
	`error` text,
	`claim_token` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tryon_request_idx` ON `tryon_jobs` (`user_id`,`request_id`);--> statement-breakpoint
CREATE INDEX `tryon_queue_idx` ON `tryon_jobs` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `upload_rate_limits` (
	`shop_id` text NOT NULL,
	`window_start` text NOT NULL,
	`count` integer NOT NULL,
	PRIMARY KEY(`shop_id`, `window_start`)
);
