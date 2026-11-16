CREATE TABLE `metric_events` (
	`session_hash` text NOT NULL,
	`event_key` text NOT NULL,
	`shop_id` text NOT NULL,
	`day` text NOT NULL,
	`kind` text NOT NULL,
	`product_id` text,
	`media_index` integer,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`session_hash`, `event_key`),
	FOREIGN KEY (`session_hash`) REFERENCES `metric_sessions`(`session_hash`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `metric_events_shop_day_kind_idx` ON `metric_events` (`shop_id`,`day`,`kind`);--> statement-breakpoint
CREATE INDEX `metric_events_product_session_idx` ON `metric_events` (`session_hash`,`product_id`,`kind`);--> statement-breakpoint
CREATE TABLE `metric_sessions` (
	`session_hash` text PRIMARY KEY NOT NULL,
	`shop_id` text NOT NULL,
	`day` text NOT NULL,
	`source` text DEFAULT 'direct' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`shop_id`) REFERENCES `shops`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `metric_sessions_shop_day_idx` ON `metric_sessions` (`shop_id`,`day`);