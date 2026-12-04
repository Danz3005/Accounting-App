CREATE TABLE `accounts` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`code` varchar(20) NOT NULL,
	`name` varchar(200) NOT NULL,
	`type` enum('asset','liability','equity','income','expense') NOT NULL,
	`parent_id` bigint unsigned,
	`is_postable` boolean NOT NULL DEFAULT true,
	`is_active` boolean NOT NULL DEFAULT true,
	`description` varchar(500),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `accounts_id` PRIMARY KEY(`id`),
	CONSTRAINT `accounts_company_code_uq` UNIQUE(`company_id`,`code`)
);
--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`entity_type` varchar(50) NOT NULL,
	`entity_id` bigint unsigned NOT NULL,
	`action` varchar(50) NOT NULL,
	`actor` varchar(200),
	`details` json,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `audit_log_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `companies` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`name` varchar(200) NOT NULL,
	`base_currency` char(3) NOT NULL DEFAULT 'USD',
	`next_entry_number` int unsigned NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `companies_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `fiscal_periods` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`name` varchar(50) NOT NULL,
	`start_date` date NOT NULL,
	`end_date` date NOT NULL,
	`status` enum('open','closed') NOT NULL DEFAULT 'open',
	`closed_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `fiscal_periods_id` PRIMARY KEY(`id`),
	CONSTRAINT `fiscal_periods_company_start_uq` UNIQUE(`company_id`,`start_date`),
	CONSTRAINT `fiscal_periods_dates_chk` CHECK(`fiscal_periods`.`end_date` >= `fiscal_periods`.`start_date`)
);
--> statement-breakpoint
CREATE TABLE `journal_entries` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`entry_number` int unsigned,
	`entry_date` date NOT NULL,
	`description` varchar(500) NOT NULL,
	`reference` varchar(100),
	`status` enum('draft','posted') NOT NULL DEFAULT 'draft',
	`reversal_of_id` bigint unsigned,
	`posted_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `journal_entries_id` PRIMARY KEY(`id`),
	CONSTRAINT `journal_entries_company_number_uq` UNIQUE(`company_id`,`entry_number`),
	CONSTRAINT `journal_entries_reversal_of_uq` UNIQUE(`reversal_of_id`),
	CONSTRAINT `journal_entries_posted_chk` CHECK((`journal_entries`.`status` = 'draft' AND `journal_entries`.`entry_number` IS NULL AND `journal_entries`.`posted_at` IS NULL)
        OR (`journal_entries`.`status` = 'posted' AND `journal_entries`.`entry_number` IS NOT NULL AND `journal_entries`.`posted_at` IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE `journal_lines` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`entry_id` bigint unsigned NOT NULL,
	`line_no` smallint unsigned NOT NULL,
	`account_id` bigint unsigned NOT NULL,
	`debit` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`credit` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`memo` varchar(500),
	CONSTRAINT `journal_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `journal_lines_entry_line_uq` UNIQUE(`entry_id`,`line_no`),
	CONSTRAINT `journal_lines_one_side_chk` CHECK((`journal_lines`.`debit` > 0 AND `journal_lines`.`credit` = 0) OR (`journal_lines`.`credit` > 0 AND `journal_lines`.`debit` = 0))
);
--> statement-breakpoint
ALTER TABLE `accounts` ADD CONSTRAINT `accounts_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `accounts` ADD CONSTRAINT `accounts_parent_fk` FOREIGN KEY (`parent_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `audit_log` ADD CONSTRAINT `audit_log_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fiscal_periods` ADD CONSTRAINT `fiscal_periods_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `journal_entries` ADD CONSTRAINT `journal_entries_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `journal_entries` ADD CONSTRAINT `journal_entries_reversal_fk` FOREIGN KEY (`reversal_of_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `journal_lines` ADD CONSTRAINT `journal_lines_entry_id_journal_entries_id_fk` FOREIGN KEY (`entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `journal_lines` ADD CONSTRAINT `journal_lines_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `accounts_company_type_idx` ON `accounts` (`company_id`,`type`);--> statement-breakpoint
CREATE INDEX `audit_log_entity_idx` ON `audit_log` (`company_id`,`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `journal_entries_company_date_idx` ON `journal_entries` (`company_id`,`entry_date`);--> statement-breakpoint
CREATE INDEX `journal_lines_account_idx` ON `journal_lines` (`account_id`);