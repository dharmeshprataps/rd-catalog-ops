CREATE TABLE `tryon_objects` (
	`object_key` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `tryon_objects_job_idx` ON `tryon_objects` (`job_id`);