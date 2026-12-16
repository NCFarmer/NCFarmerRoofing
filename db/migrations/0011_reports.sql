CREATE TABLE `reports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`period` text NOT NULL,
	`file_key` text NOT NULL,
	`size` integer NOT NULL,
	`made_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `reports_period` ON `reports` (`period`);--> statement-breakpoint
DELETE FROM `settings` WHERE `key` IN ('sheetToken', 'sheetContactInfo');
