ALTER TABLE `jobs` ADD `job_type` text DEFAULT 'insurance' NOT NULL;--> statement-breakpoint
ALTER TABLE `jobs` ADD `total_value_cents` integer;--> statement-breakpoint
ALTER TABLE `jobs` ADD `paid_at` text;--> statement-breakpoint
UPDATE `jobs` SET `paid_at` = substr(`updated_at`, 1, 10) WHERE `paid_in_full` = 1 AND `paid_at` IS NULL;
