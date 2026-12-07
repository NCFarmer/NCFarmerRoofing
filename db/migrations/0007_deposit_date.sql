ALTER TABLE `jobs` ADD `sold_at` text;--> statement-breakpoint
UPDATE `jobs` SET `sold_at` = coalesce(date(`build_date`, '-7 days'), `paid_at`, substr(`stage_entered_at`, 1, 10)) WHERE `sold_at` IS NULL AND (`paid_in_full` = 1 OR `stage` IN ('job_scheduled', 'build_complete', 'completion_docs_sent', 'depreciation_received', 'paid_in_full'));
