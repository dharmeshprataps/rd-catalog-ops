CREATE TABLE `v2_product_measurements` (
	`product_id` text PRIMARY KEY NOT NULL,
	`data_json` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `v2_products`(`id`) ON UPDATE no action ON DELETE cascade
);
