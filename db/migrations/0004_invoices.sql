CREATE TABLE `invoices` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`job_id` integer NOT NULL,
	`number` integer NOT NULL,
	`issued_on` text NOT NULL,
	`items` text DEFAULT '[]' NOT NULL,
	`deposit_cents` integer,
	`final_kind` text DEFAULT 'due' NOT NULL,
	`final_cents` integer,
	`notes` text,
	`created_by_id` integer NOT NULL,
	`token` text NOT NULL,
	`sent_at` text,
	`sent_via` text,
	`sent_to` text,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invoices_number` ON `invoices` (`number`);--> statement-breakpoint
CREATE UNIQUE INDEX `invoices_token` ON `invoices` (`token`);--> statement-breakpoint
CREATE INDEX `invoices_job` ON `invoices` (`job_id`);