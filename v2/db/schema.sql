-- V2 uses separate tables and one membership-based identity model.

CREATE TABLE `v2_accounts` (
  `id` text NOT NULL PRIMARY KEY,
  `email` text NOT NULL,
  `display_name` text NOT NULL,
  `password_hash` text NOT NULL,
  `created_at` integer NOT NULL
);

CREATE UNIQUE INDEX `v2_accounts_email_unique` ON `v2_accounts` (`email`);

CREATE TABLE `v2_sessions` (
  `token_hash` text NOT NULL PRIMARY KEY,
  `account_id` text NOT NULL REFERENCES `v2_accounts`(`id`),
  `created_at` integer NOT NULL,
  `expires_at` integer NOT NULL
);

CREATE INDEX `v2_sessions_account_id_created_at_idx` ON `v2_sessions` (`account_id`,`created_at`);

CREATE INDEX `v2_sessions_expires_at_idx` ON `v2_sessions` (`expires_at`);

CREATE TABLE `v2_auth_limits` (
  `key` text NOT NULL PRIMARY KEY,
  `window_start` integer NOT NULL,
  `count` integer NOT NULL,
  `expires_at` integer NOT NULL
);

CREATE INDEX `v2_auth_limits_expires_at_idx` ON `v2_auth_limits` (`expires_at`);

CREATE TABLE `v2_shops` (
  `id` text NOT NULL PRIMARY KEY,
  `slug` text NOT NULL,
  `name` text NOT NULL,
  `instagram_handle` text NOT NULL DEFAULT '',
  `whatsapp_number` text NOT NULL DEFAULT '',
  `description` text NOT NULL DEFAULT '',
  `logo_asset_id` text,
  `hero_asset_id` text,
  `draft_version` integer NOT NULL DEFAULT 1,
  `mutation_token` text NOT NULL DEFAULT '',
  `published_revision_id` text,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);

CREATE UNIQUE INDEX `v2_shops_slug_unique` ON `v2_shops` (`slug`);

CREATE TABLE `v2_memberships` (
  `shop_id` text NOT NULL REFERENCES `v2_shops`(`id`),
  `account_id` text NOT NULL REFERENCES `v2_accounts`(`id`),
  `role` text NOT NULL DEFAULT 'owner',
  `created_at` text NOT NULL,
  PRIMARY KEY(`shop_id`,`account_id`)
);

CREATE INDEX `v2_memberships_account_id_created_at_idx` ON `v2_memberships` (`account_id`,`created_at`);

CREATE TABLE `v2_themes` (
  `shop_id` text NOT NULL PRIMARY KEY REFERENCES `v2_shops`(`id`),
  `config_json` text NOT NULL,
  `version` integer NOT NULL DEFAULT 1,
  `updated_at` text NOT NULL
);

CREATE TABLE `v2_assets` (
  `id` text NOT NULL PRIMARY KEY,
  `shop_id` text NOT NULL REFERENCES `v2_shops`(`id`),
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
  `validation_status` text NOT NULL DEFAULT 'pending',
  `quality_json` text NOT NULL DEFAULT '{}',
  `created_at` text NOT NULL
);

CREATE UNIQUE INDEX `v2_assets_shop_id_sha256_unique` ON `v2_assets` (`shop_id`,`sha256`);

CREATE UNIQUE INDEX `v2_assets_object_key_unique` ON `v2_assets` (`object_key`);

CREATE INDEX `v2_assets_shop_id_validation_status_idx` ON `v2_assets` (`shop_id`,`validation_status`);

CREATE TABLE `v2_products` (
  `id` text NOT NULL PRIMARY KEY,
  `shop_id` text NOT NULL REFERENCES `v2_shops`(`id`),
  `title` text NOT NULL DEFAULT '',
  `description` text NOT NULL DEFAULT '',
  `price_minor` integer,
  `currency` text NOT NULL DEFAULT 'INR',
  `price_on_request` integer NOT NULL DEFAULT 1,
  `sizes_json` text NOT NULL DEFAULT '[]',
  `colour` text NOT NULL DEFAULT '',
  `fabric` text NOT NULL DEFAULT '',
  `work` text NOT NULL DEFAULT '',
  `availability` text NOT NULL DEFAULT '',
  `status` text NOT NULL DEFAULT 'draft',
  `sort_order` integer NOT NULL DEFAULT 0,
  `version` integer NOT NULL DEFAULT 1,
  `cover_asset_id` text,
  `reel_urls_json` text NOT NULL DEFAULT '[]',
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);

CREATE INDEX `v2_products_shop_id_status_sort_order_idx` ON `v2_products` (`shop_id`,`status`,`sort_order`);

CREATE TABLE IF NOT EXISTS `v2_product_measurements` (
  `product_id` text NOT NULL PRIMARY KEY REFERENCES `v2_products`(`id`) ON DELETE cascade,
  `data_json` text NOT NULL,
  `updated_at` text NOT NULL
);

CREATE TABLE `v2_product_media` (
  `product_id` text NOT NULL REFERENCES `v2_products`(`id`),
  `asset_id` text NOT NULL REFERENCES `v2_assets`(`id`),
  `position` integer NOT NULL,
  `alt_text` text DEFAULT '' NOT NULL,
  PRIMARY KEY(`product_id`,`asset_id`)
);

CREATE INDEX `v2_product_media_asset_id_idx` ON `v2_product_media` (`asset_id`);

CREATE TABLE `v2_collections` (
  `id` text NOT NULL PRIMARY KEY,
  `shop_id` text NOT NULL REFERENCES `v2_shops`(`id`),
  `name` text NOT NULL,
  `slug` text NOT NULL,
  `cover_asset_id` text,
  `sort_order` integer NOT NULL DEFAULT 0,
  `version` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);

CREATE UNIQUE INDEX `v2_collections_shop_id_slug_unique` ON `v2_collections` (`shop_id`,`slug`);

CREATE INDEX `v2_collections_shop_id_sort_order_idx` ON `v2_collections` (`shop_id`,`sort_order`);

CREATE TABLE `v2_collection_products` (
  `collection_id` text NOT NULL REFERENCES `v2_collections`(`id`),
  `product_id` text NOT NULL REFERENCES `v2_products`(`id`),
  `position` integer NOT NULL,
  PRIMARY KEY(`collection_id`,`product_id`)
);

CREATE TABLE `v2_publications` (
  `id` text NOT NULL PRIMARY KEY,
  `shop_id` text NOT NULL REFERENCES `v2_shops`(`id`),
  `revision` integer NOT NULL,
  `snapshot_json` text NOT NULL,
  `content_hash` text NOT NULL,
  `published_by` text NOT NULL REFERENCES `v2_accounts`(`id`),
  `created_at` text NOT NULL
);

CREATE UNIQUE INDEX `v2_publications_shop_id_revision_unique` ON `v2_publications` (`shop_id`,`revision`);

CREATE TABLE `v2_publication_assets` (
  `publication_id` text NOT NULL REFERENCES `v2_publications`(`id`),
  `asset_id` text NOT NULL REFERENCES `v2_assets`(`id`),
  PRIMARY KEY(`publication_id`,`asset_id`)
);

CREATE INDEX `v2_publication_assets_asset_id_idx` ON `v2_publication_assets` (`asset_id`);

CREATE TABLE `v2_sources` (
  `id` text NOT NULL PRIMARY KEY,
  `shop_id` text NOT NULL REFERENCES `v2_shops`(`id`),
  `provider` text NOT NULL,
  `external_id` text NOT NULL,
  `canonical_url` text NOT NULL,
  `caption` text NOT NULL DEFAULT '',
  `status` text NOT NULL DEFAULT 'captured',
  `metadata_json` text NOT NULL DEFAULT '{}',
  `version` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);

CREATE UNIQUE INDEX `v2_sources_shop_id_provider_external_id_unique` ON `v2_sources` (`shop_id`,`provider`,`external_id`);

CREATE INDEX `v2_sources_shop_id_created_at_idx` ON `v2_sources` (`shop_id`,`created_at`);

CREATE TABLE `v2_source_assets` (
  `source_id` text NOT NULL REFERENCES `v2_sources`(`id`),
  `asset_id` text NOT NULL REFERENCES `v2_assets`(`id`),
  `position` integer NOT NULL,
  PRIMARY KEY(`source_id`,`asset_id`)
);

CREATE TABLE `v2_jobs` (
  `id` text NOT NULL PRIMARY KEY,
  `shop_id` text NOT NULL REFERENCES `v2_shops`(`id`),
  `kind` text NOT NULL,
  `status` text NOT NULL DEFAULT 'queued',
  `stage` text NOT NULL DEFAULT 'collect',
  `request_id` text NOT NULL,
  `input_json` text NOT NULL DEFAULT '{}',
  `progress_json` text NOT NULL DEFAULT '{}',
  `lease_token_hash` text,
  `lease_expires_at` integer,
  `attempts` integer NOT NULL DEFAULT 0,
  `error_code` text,
  `error_message` text,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);

CREATE UNIQUE INDEX `v2_jobs_shop_id_request_id_unique` ON `v2_jobs` (`shop_id`,`request_id`);

CREATE INDEX `v2_jobs_status_created_at_idx` ON `v2_jobs` (`status`,`created_at`);

CREATE INDEX `v2_jobs_shop_id_created_at_idx` ON `v2_jobs` (`shop_id`,`created_at`);

CREATE TABLE `v2_captures` (
  `id` text NOT NULL PRIMARY KEY,
  `source_id` text NOT NULL REFERENCES `v2_sources`(`id`),
  `job_id` text NOT NULL REFERENCES `v2_jobs`(`id`),
  `content_hash` text NOT NULL,
  `metadata_json` text NOT NULL DEFAULT '{}',
  `created_at` text NOT NULL
);

CREATE UNIQUE INDEX `v2_captures_source_id_job_id_content_hash_unique` ON `v2_captures` (`source_id`,`job_id`,`content_hash`);

CREATE TABLE `v2_job_stages` (
  `id` text NOT NULL PRIMARY KEY,
  `job_id` text NOT NULL REFERENCES `v2_jobs`(`id`),
  `stage_key` text NOT NULL,
  `source_id` text REFERENCES `v2_sources`(`id`),
  `stage` text NOT NULL,
  `status` text NOT NULL,
  `output_json` text NOT NULL DEFAULT '{}',
  `attempt_count` integer NOT NULL DEFAULT 0,
  `updated_at` text NOT NULL
);

CREATE UNIQUE INDEX `v2_job_stages_job_id_stage_key_unique` ON `v2_job_stages` (`job_id`,`stage_key`);

CREATE TABLE `v2_events` (
  `id` text NOT NULL PRIMARY KEY,
  `shop_id` text NOT NULL REFERENCES `v2_shops`(`id`),
  `job_id` text REFERENCES `v2_jobs`(`id`),
  `type` text NOT NULL,
  `payload_json` text NOT NULL DEFAULT '{}',
  `created_at` text NOT NULL
);

CREATE INDEX `v2_events_shop_id_created_at_idx` ON `v2_events` (`shop_id`,`created_at`);

CREATE INDEX `v2_events_job_id_created_at_idx` ON `v2_events` (`job_id`,`created_at`);

CREATE TABLE `v2_metric_events` (
  `id` text NOT NULL PRIMARY KEY,
  `shop_id` text NOT NULL REFERENCES `v2_shops`(`id`),
  `product_id` text,
  `publication_id` text NOT NULL REFERENCES `v2_publications`(`id`),
  `type` text NOT NULL,
  `session_hash` text NOT NULL,
  `created_at` text NOT NULL
);

CREATE INDEX `v2_metric_events_shop_id_created_at_type_idx` ON `v2_metric_events` (`shop_id`,`created_at`,`type`);

CREATE TABLE `v2_invitations` (
  `id` text NOT NULL PRIMARY KEY,
  `request_id` text NOT NULL,
  `input_hash` text NOT NULL,
  `token_hash` text NOT NULL,
  `shop_id` text NOT NULL REFERENCES `v2_shops`(`id`),
  `email` text NOT NULL,
  `created_at` integer NOT NULL,
  `expires_at` integer NOT NULL,
  `consumed_at` integer,
  `consumed_by` text REFERENCES `v2_accounts`(`id`),
  `revoked_at` integer
);

CREATE UNIQUE INDEX `v2_invitations_request_id_unique` ON `v2_invitations` (`request_id`);

CREATE UNIQUE INDEX `v2_invitations_token_hash_unique` ON `v2_invitations` (`token_hash`);

CREATE INDEX `v2_invitations_shop_id_email_idx` ON `v2_invitations` (`shop_id`,`email`);

CREATE TABLE `v2_worker_state` (
  `id` text NOT NULL PRIMARY KEY,
  `heartbeat` integer NOT NULL,
  `capabilities_json` text NOT NULL DEFAULT '{}'
);
