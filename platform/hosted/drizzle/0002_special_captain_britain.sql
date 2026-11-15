CREATE TABLE `catalog_intake_requests` (
	`shop_id` text NOT NULL,
	`request_id` text NOT NULL,
	`payload_hash` text NOT NULL,
	`source_id` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`shop_id`, `request_id`),
	FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_id`) REFERENCES `catalog_sources`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `catalog_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`shop_id` text NOT NULL,
	`source_kind` text NOT NULL,
	`source_key` text NOT NULL,
	`source_url` text NOT NULL,
	`product_id` text NOT NULL,
	`request_id` text NOT NULL,
	`payload_hash` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `catalog_source_identity_idx` ON `catalog_sources` (`shop_id`,`source_kind`,`source_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `catalog_source_request_idx` ON `catalog_sources` (`shop_id`,`request_id`);--> statement-breakpoint
CREATE INDEX `catalog_sources_shop_idx` ON `catalog_sources` (`shop_id`,`created_at`);