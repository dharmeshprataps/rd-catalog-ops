CREATE TABLE `seller_bootstraps` (
	`shop_id` text PRIMARY KEY NOT NULL,
	`owner_email_hash` text NOT NULL,
	`placeholder_owner_id` text NOT NULL,
	`config_hash` text NOT NULL,
	`claimed_user_id` text,
	`created_at` text NOT NULL,
	`claimed_at` text,
	FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `seller_bootstraps_owner_email_hash_unique` ON `seller_bootstraps` (`owner_email_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `seller_bootstraps_placeholder_owner_id_unique` ON `seller_bootstraps` (`placeholder_owner_id`);