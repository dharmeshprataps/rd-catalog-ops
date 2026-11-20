CREATE TABLE `seller_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`display_name` text NOT NULL,
	`password_hash` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `seller_accounts_email_unique` ON `seller_accounts` (`email`);--> statement-breakpoint
CREATE TABLE `seller_auth_rate_limits` (
	`key` text PRIMARY KEY NOT NULL,
	`window_start` integer NOT NULL,
	`count` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `seller_auth_rate_expiry_idx` ON `seller_auth_rate_limits` (`expires_at`);--> statement-breakpoint
CREATE TABLE `seller_invites` (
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
	FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `seller_invites_request_id_unique` ON `seller_invites` (`request_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `seller_invites_token_hash_unique` ON `seller_invites` (`token_hash`);--> statement-breakpoint
CREATE INDEX `seller_invites_shop_email_idx` ON `seller_invites` (`shop_id`,`email`);--> statement-breakpoint
CREATE TABLE `seller_sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `seller_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `seller_sessions_user_idx` ON `seller_sessions` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `seller_sessions_expiry_idx` ON `seller_sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `shop_memberships` (
	`shop_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text DEFAULT 'owner' NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`shop_id`, `user_id`),
	FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `shop_memberships_user_idx` ON `shop_memberships` (`user_id`,`created_at`);