CREATE TABLE `work_orders` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`job_id` integer NOT NULL,
	`fields` text DEFAULT '{}' NOT NULL,
	`rep_id` integer,
	`created_by_id` integer NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`token` text NOT NULL,
	`sent_at` text,
	`sent_to` text,
	`viewed_at` text,
	`signed_at` text,
	`signed_name` text,
	`signed_ip` text,
	`signed_ua` text,
	`signed_document_id` integer,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`rep_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`signed_document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `work_orders_token` ON `work_orders` (`token`);--> statement-breakpoint
CREATE INDEX `work_orders_job` ON `work_orders` (`job_id`);
