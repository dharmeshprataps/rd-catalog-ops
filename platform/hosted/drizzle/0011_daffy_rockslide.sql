CREATE TABLE `v2_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`display_name` text NOT NULL,
	`password_hash` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `v2_accounts_email_unique` ON `v2_accounts` (`email`);--> statement-breakpoint
CREATE TABLE `v2_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`shop_id` text NOT NULL,
	`object_key` text NOT NULL,
	`sha256` text NOT NULL,
	`kind` text NOT NULL,
	`mime_type` text NOT NULL,
	`byte_size` integer NOT NULL,
	`width` integer,
	`height` integer,
	`duration_ms` integer,
	`provenance` text NOT NULL,
	`source_post_id` text,
	`parent_asset_id` text,
	`frame_timestamp_ms` integer,
	`validation_status` text DEFAULT 'pending' NOT NULL,
	`quality_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`shop_id`) REFERENCES `v2_shops`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `v2_assets_shop_id_sha256_unique` ON `v2_assets` (`shop_id`,`sha256`);--> statement-breakpoint
CREATE UNIQUE INDEX `v2_assets_object_key_unique` ON `v2_assets` (`object_key`);--> statement-breakpoint
CREATE INDEX `v2_assets_shop_id_validation_status_idx` ON `v2_assets` (`shop_id`,`validation_status`);--> statement-breakpoint
CREATE TABLE `v2_auth_limits` (
	`key` text PRIMARY KEY NOT NULL,
	`window_start` integer NOT NULL,
	`count` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `v2_auth_limits_expires_at_idx` ON `v2_auth_limits` (`expires_at`);--> statement-breakpoint
CREATE TABLE `v2_captures` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`job_id` text NOT NULL,
	`content_hash` text NOT NULL,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `v2_sources`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`job_id`) REFERENCES `v2_jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `v2_captures_source_id_job_id_content_hash_unique` ON `v2_captures` (`source_id`,`job_id`,`content_hash`);--> statement-breakpoint
CREATE TABLE `v2_collection_products` (
	`collection_id` text NOT NULL,
	`product_id` text NOT NULL,
	`position` integer NOT NULL,
	PRIMARY KEY(`collection_id`, `product_id`),
	FOREIGN KEY (`collection_id`) REFERENCES `v2_collections`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `v2_products`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `v2_collections` (
	`id` text PRIMARY KEY NOT NULL,
	`shop_id` text NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`cover_asset_id` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`shop_id`) REFERENCES `v2_shops`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `v2_collections_shop_id_slug_unique` ON `v2_collections` (`shop_id`,`slug`);--> statement-breakpoint
CREATE INDEX `v2_collections_shop_id_sort_order_idx` ON `v2_collections` (`shop_id`,`sort_order`);--> statement-breakpoint
CREATE TABLE `v2_events` (
	`id` text PRIMARY KEY NOT NULL,
	`shop_id` text NOT NULL,
	`job_id` text,
	`type` text NOT NULL,
	`payload_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`shop_id`) REFERENCES `v2_shops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`job_id`) REFERENCES `v2_jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `v2_events_shop_id_created_at_idx` ON `v2_events` (`shop_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `v2_events_job_id_created_at_idx` ON `v2_events` (`job_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `v2_invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`input_hash` text NOT NULL,
	`token_hash` text NOT NULL,
	`shop_id` text NOT NULL,
	`email` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`consumed_at` integer,
	`consumed_by` text,
	`revoked_at` integer,
	FOREIGN KEY (`shop_id`) REFERENCES `v2_shops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`consumed_by`) REFERENCES `v2_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `v2_invitations_request_id_unique` ON `v2_invitations` (`request_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `v2_invitations_token_hash_unique` ON `v2_invitations` (`token_hash`);--> statement-breakpoint
CREATE INDEX `v2_invitations_shop_id_email_idx` ON `v2_invitations` (`shop_id`,`email`);--> statement-breakpoint
CREATE TABLE `v2_job_stages` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`stage_key` text NOT NULL,
	`source_id` text,
	`stage` text NOT NULL,
	`status` text NOT NULL,
	`output_json` text DEFAULT '{}' NOT NULL,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `v2_jobs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_id`) REFERENCES `v2_sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `v2_job_stages_job_id_stage_key_unique` ON `v2_job_stages` (`job_id`,`stage_key`);--> statement-breakpoint
CREATE TABLE `v2_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`shop_id` text NOT NULL,
	`kind` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`stage` text DEFAULT 'collect' NOT NULL,
	`request_id` text NOT NULL,
	`input_json` text DEFAULT '{}' NOT NULL,
	`progress_json` text DEFAULT '{}' NOT NULL,
	`lease_token_hash` text,
	`lease_expires_at` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	`error_code` text,
	`error_message` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`shop_id`) REFERENCES `v2_shops`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `v2_jobs_shop_id_request_id_unique` ON `v2_jobs` (`shop_id`,`request_id`);--> statement-breakpoint
CREATE INDEX `v2_jobs_status_created_at_idx` ON `v2_jobs` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `v2_jobs_shop_id_created_at_idx` ON `v2_jobs` (`shop_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `v2_memberships` (
	`shop_id` text NOT NULL,
	`account_id` text NOT NULL,
	`role` text DEFAULT 'owner' NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`shop_id`, `account_id`),
	FOREIGN KEY (`shop_id`) REFERENCES `v2_shops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `v2_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `v2_memberships_account_id_created_at_idx` ON `v2_memberships` (`account_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `v2_metric_events` (
	`id` text PRIMARY KEY NOT NULL,
	`shop_id` text NOT NULL,
	`product_id` text,
	`publication_id` text NOT NULL,
	`type` text NOT NULL,
	`session_hash` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`shop_id`) REFERENCES `v2_shops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`publication_id`) REFERENCES `v2_publications`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `v2_metric_events_shop_id_created_at_type_idx` ON `v2_metric_events` (`shop_id`,`created_at`,`type`);--> statement-breakpoint
CREATE TABLE `v2_product_media` (
	`product_id` text NOT NULL,
	`asset_id` text NOT NULL,
	`position` integer NOT NULL,
	PRIMARY KEY(`product_id`, `asset_id`),
	FOREIGN KEY (`product_id`) REFERENCES `v2_products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `v2_assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `v2_product_media_asset_id_idx` ON `v2_product_media` (`asset_id`);--> statement-breakpoint
CREATE TABLE `v2_products` (
	`id` text PRIMARY KEY NOT NULL,
	`shop_id` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`price_minor` integer,
	`currency` text DEFAULT 'INR' NOT NULL,
	`price_on_request` integer DEFAULT 1 NOT NULL,
	`sizes_json` text DEFAULT '[]' NOT NULL,
	`colour` text DEFAULT '' NOT NULL,
	`fabric` text DEFAULT '' NOT NULL,
	`work` text DEFAULT '' NOT NULL,
	`availability` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`cover_asset_id` text,
	`reel_urls_json` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`shop_id`) REFERENCES `v2_shops`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `v2_products_shop_id_status_sort_order_idx` ON `v2_products` (`shop_id`,`status`,`sort_order`);--> statement-breakpoint
CREATE TABLE `v2_publication_assets` (
	`publication_id` text NOT NULL,
	`asset_id` text NOT NULL,
	PRIMARY KEY(`publication_id`, `asset_id`),
	FOREIGN KEY (`publication_id`) REFERENCES `v2_publications`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `v2_assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `v2_publication_assets_asset_id_idx` ON `v2_publication_assets` (`asset_id`);--> statement-breakpoint
CREATE TABLE `v2_publications` (
	`id` text PRIMARY KEY NOT NULL,
	`shop_id` text NOT NULL,
	`revision` integer NOT NULL,
	`snapshot_json` text NOT NULL,
	`content_hash` text NOT NULL,
	`published_by` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`shop_id`) REFERENCES `v2_shops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`published_by`) REFERENCES `v2_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `v2_publications_shop_id_revision_unique` ON `v2_publications` (`shop_id`,`revision`);--> statement-breakpoint
CREATE TABLE `v2_sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `v2_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `v2_sessions_account_id_created_at_idx` ON `v2_sessions` (`account_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `v2_sessions_expires_at_idx` ON `v2_sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `v2_shops` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`instagram_handle` text DEFAULT '' NOT NULL,
	`whatsapp_number` text DEFAULT '' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`logo_asset_id` text,
	`hero_asset_id` text,
	`draft_version` integer DEFAULT 1 NOT NULL,
	`mutation_token` text DEFAULT '' NOT NULL,
	`published_revision_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `v2_shops_slug_unique` ON `v2_shops` (`slug`);--> statement-breakpoint
CREATE TABLE `v2_source_assets` (
	`source_id` text NOT NULL,
	`asset_id` text NOT NULL,
	`position` integer NOT NULL,
	PRIMARY KEY(`source_id`, `asset_id`),
	FOREIGN KEY (`source_id`) REFERENCES `v2_sources`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`asset_id`) REFERENCES `v2_assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `v2_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`shop_id` text NOT NULL,
	`provider` text NOT NULL,
	`external_id` text NOT NULL,
	`canonical_url` text NOT NULL,
	`caption` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'captured' NOT NULL,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`shop_id`) REFERENCES `v2_shops`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `v2_sources_shop_id_provider_external_id_unique` ON `v2_sources` (`shop_id`,`provider`,`external_id`);--> statement-breakpoint
CREATE INDEX `v2_sources_shop_id_created_at_idx` ON `v2_sources` (`shop_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `v2_themes` (
	`shop_id` text PRIMARY KEY NOT NULL,
	`config_json` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`shop_id`) REFERENCES `v2_shops`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `v2_worker_state` (
	`id` text PRIMARY KEY NOT NULL,
	`heartbeat` integer NOT NULL,
	`capabilities_json` text DEFAULT '{}' NOT NULL
);
