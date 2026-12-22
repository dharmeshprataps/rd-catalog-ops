ALTER TABLE `instagram_import_jobs` ADD `retry_capture_id` text;--> statement-breakpoint
ALTER TABLE `products` ADD `listing_type` text DEFAULT 'sale' NOT NULL;--> statement-breakpoint
ALTER TABLE `products` ADD `security_deposit` text DEFAULT '' NOT NULL;