CREATE TABLE `contacts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`first_name` text NOT NULL,
	`last_name` text NOT NULL,
	`phone` text NOT NULL,
	`phone_key` text NOT NULL,
	`email` text,
	`lead_source` text NOT NULL,
	`storm_tag` text,
	`notes` text,
	`assigned_rep_id` integer NOT NULL,
	`archived` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`assigned_rep_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `contacts_phone_key` ON `contacts` (`phone_key`);--> statement-breakpoint
CREATE INDEX `contacts_rep` ON `contacts` (`assigned_rep_id`);--> statement-breakpoint
CREATE TABLE `documents` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`job_id` integer NOT NULL,
	`type` text NOT NULL,
	`file_key` text NOT NULL,
	`file_name` text NOT NULL,
	`mime_type` text NOT NULL,
	`size` integer NOT NULL,
	`uploaded_by_user_id` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`uploaded_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `documents_job` ON `documents` (`job_id`);--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`property_id` integer NOT NULL,
	`stage` text DEFAULT 'new_lead' NOT NULL,
	`stage_entered_at` text NOT NULL,
	`inspection_date` text,
	`insurance_company` text,
	`claim_number` text,
	`date_of_loss` text,
	`adjuster_name` text,
	`adjuster_phone` text,
	`adjuster_meeting_date` text,
	`claim_decision` text,
	`denied_action` text,
	`build_date` text,
	`crew_user_ids` text DEFAULT '[]' NOT NULL,
	`acv_received` integer DEFAULT false NOT NULL,
	`depreciation_received` integer DEFAULT false NOT NULL,
	`paid_in_full` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `jobs_property` ON `jobs` (`property_id`);--> statement-breakpoint
CREATE INDEX `jobs_stage` ON `jobs` (`stage`);--> statement-breakpoint
CREATE TABLE `photo_tags` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`photo_id` integer NOT NULL,
	`tag` text NOT NULL,
	FOREIGN KEY (`photo_id`) REFERENCES `photos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `photo_tags_unique` ON `photo_tags` (`photo_id`,`tag`);--> statement-breakpoint
CREATE TABLE `photos` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`job_id` integer NOT NULL,
	`album` text NOT NULL,
	`file_key` text NOT NULL,
	`thumb_key` text NOT NULL,
	`display_key` text NOT NULL,
	`mime_type` text NOT NULL,
	`file_name` text NOT NULL,
	`width` integer,
	`height` integer,
	`taken_at` text NOT NULL,
	`lat` real,
	`lng` real,
	`taken_by_user_id` integer NOT NULL,
	`caption` text,
	`original_photo_id` integer,
	`source` text NOT NULL,
	`client_id` text,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`taken_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `photos_job` ON `photos` (`job_id`);--> statement-breakpoint
CREATE INDEX `photos_taken_at` ON `photos` (`taken_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `photos_client_id` ON `photos` (`client_id`);--> statement-breakpoint
CREATE TABLE `properties` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`contact_id` integer NOT NULL,
	`street` text NOT NULL,
	`city` text NOT NULL,
	`state` text NOT NULL,
	`zip` text NOT NULL,
	`lat` real,
	`lng` real,
	`street_key` text NOT NULL,
	FOREIGN KEY (`contact_id`) REFERENCES `contacts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `properties_contact` ON `properties` (`contact_id`);--> statement-breakpoint
CREATE INDEX `properties_street_key` ON `properties` (`street_key`);--> statement-breakpoint
CREATE TABLE `settings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`key` text NOT NULL,
	`value` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `settings_key` ON `settings` (`key`);--> statement-breakpoint
CREATE TABLE `share_links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`job_id` integer NOT NULL,
	`token` text NOT NULL,
	`photo_ids` text,
	`created_by_user_id` integer NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `share_links_token` ON `share_links` (`token`);--> statement-breakpoint
CREATE TABLE `stage_changes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`job_id` integer NOT NULL,
	`from_stage` text,
	`to_stage` text NOT NULL,
	`user_id` integer NOT NULL,
	`at` text NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `stage_changes_job` ON `stage_changes` (`job_id`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`name` text NOT NULL,
	`role` text NOT NULL,
	`active` integer DEFAULT true NOT NULL
);
