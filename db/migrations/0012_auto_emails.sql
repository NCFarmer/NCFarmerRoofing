CREATE TABLE `auto_emails` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`job_id` integer NOT NULL,
	`stage` text NOT NULL,
	`template_id` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`send_after` text NOT NULL,
	`moved_by_id` integer NOT NULL,
	`detail` text,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auto_emails_job_stage` ON `auto_emails` (`job_id`,`stage`);--> statement-breakpoint
CREATE INDEX `auto_emails_status` ON `auto_emails` (`status`);
