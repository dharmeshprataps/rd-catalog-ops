CREATE TABLE `outreach_prospect_products` (
	`prospect_id` text NOT NULL,
	`product_id` text NOT NULL,
	`source_id` text NOT NULL,
	`snapshot_json` text NOT NULL,
	PRIMARY KEY(`prospect_id`, `product_id`),
	FOREIGN KEY (`prospect_id`) REFERENCES `outreach_prospects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_id`) REFERENCES `catalog_sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `outreach_prospects` (
	`id` text PRIMARY KEY NOT NULL,
	`profile_handle` text NOT NULL,
	`profile_url` text NOT NULL,
	`shop_id` text NOT NULL,
	`placeholder_owner_id` text NOT NULL,
	`import_request_id` text NOT NULL,
	`preview_token` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `outreach_prospects_profile_handle_unique` ON `outreach_prospects` (`profile_handle`);--> statement-breakpoint
CREATE UNIQUE INDEX `outreach_prospects_shop_id_unique` ON `outreach_prospects` (`shop_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `outreach_prospects_placeholder_owner_id_unique` ON `outreach_prospects` (`placeholder_owner_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `outreach_prospects_preview_token_unique` ON `outreach_prospects` (`preview_token`);--> statement-breakpoint
ALTER TABLE `instagram_import_jobs` ADD `started_at` integer;--> statement-breakpoint
UPDATE `instagram_import_jobs` SET `started_at`=`updated_at` WHERE `claim_token` IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `instagram_single_processing_idx` ON `instagram_import_jobs` ((1)) WHERE "instagram_import_jobs"."status" IN ('collecting','analyzing','applying');
