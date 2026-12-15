CREATE TABLE `issues` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`job_id` integer NOT NULL,
	`kind` text NOT NULL,
	`description` text NOT NULL,
	`assigned_to_id` integer,
	`created_by_id` integer NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`fixed_at` text,
	`fixed_by_id` integer,
	`fix_note` text,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`assigned_to_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`fixed_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `issues_job` ON `issues` (`job_id`);--> statement-breakpoint
CREATE INDEX `issues_status` ON `issues` (`status`);--> statement-breakpoint
CREATE TABLE `deposits` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`job_id` integer NOT NULL,
	`token` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`description` text,
	`created_by_id` integer NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`session_id` text,
	`method` text,
	`paid_at` text,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `deposits_token` ON `deposits` (`token`);--> statement-breakpoint
CREATE INDEX `deposits_job` ON `deposits` (`job_id`);
