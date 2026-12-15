CREATE TABLE `asset_classes` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`name` varchar(120) NOT NULL,
	`rate` decimal(7,4) NOT NULL,
	`asset_account_id` bigint unsigned NOT NULL,
	`accumulated_account_id` bigint unsigned NOT NULL,
	`expense_account_id` bigint unsigned NOT NULL,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `asset_classes_id` PRIMARY KEY(`id`),
	CONSTRAINT `asset_classes_name_uq` UNIQUE(`company_id`,`name`),
	CONSTRAINT `asset_classes_rate_chk` CHECK(`asset_classes`.`rate` >= 0 AND `asset_classes`.`rate` <= 100),
	CONSTRAINT `asset_classes_accounts_chk` CHECK(`asset_classes`.`asset_account_id` <> `asset_classes`.`accumulated_account_id`)
);
--> statement-breakpoint
CREATE TABLE `depreciation_run_lines` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`run_id` bigint unsigned NOT NULL,
	`asset_id` bigint unsigned NOT NULL,
	`amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	CONSTRAINT `depreciation_run_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `depreciation_run_lines_asset_uq` UNIQUE(`run_id`,`asset_id`),
	CONSTRAINT `depreciation_run_lines_amount_chk` CHECK(`depreciation_run_lines`.`amount` > 0)
);
--> statement-breakpoint
CREATE TABLE `depreciation_runs` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`run_number` int unsigned NOT NULL,
	`status` enum('posted','void') NOT NULL DEFAULT 'posted',
	`run_date` date NOT NULL,
	`notes` varchar(1000),
	`journal_entry_id` bigint unsigned NOT NULL,
	`void_entry_id` bigint unsigned,
	`created_by` bigint unsigned,
	`voided_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`voided_at` datetime(3),
	CONSTRAINT `depreciation_runs_id` PRIMARY KEY(`id`),
	CONSTRAINT `depreciation_runs_number_uq` UNIQUE(`company_id`,`run_number`),
	CONSTRAINT `depreciation_runs_entry_uq` UNIQUE(`journal_entry_id`),
	CONSTRAINT `depreciation_runs_status_chk` CHECK((`depreciation_runs`.`status` = 'posted' AND `depreciation_runs`.`void_entry_id` IS NULL) OR (`depreciation_runs`.`status` = 'void' AND `depreciation_runs`.`void_entry_id` IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE `fixed_assets` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`class_id` bigint unsigned NOT NULL,
	`name` varchar(200) NOT NULL,
	`reference` varchar(100),
	`acquired_date` date NOT NULL,
	`cost` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`depreciation_start_date` date NOT NULL,
	`opening_accumulated` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`disposed_date` date,
	`notes` varchar(1000),
	`created_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `fixed_assets_id` PRIMARY KEY(`id`),
	CONSTRAINT `fixed_assets_cost_chk` CHECK(`fixed_assets`.`cost` > 0),
	CONSTRAINT `fixed_assets_opening_chk` CHECK(`fixed_assets`.`opening_accumulated` >= 0 AND `fixed_assets`.`opening_accumulated` <= `fixed_assets`.`cost`),
	CONSTRAINT `fixed_assets_start_chk` CHECK(`fixed_assets`.`depreciation_start_date` >= `fixed_assets`.`acquired_date`),
	CONSTRAINT `fixed_assets_disposed_chk` CHECK(`fixed_assets`.`disposed_date` IS NULL OR `fixed_assets`.`disposed_date` >= `fixed_assets`.`acquired_date`)
);
--> statement-breakpoint
ALTER TABLE `companies` ADD `next_depreciation_number` int unsigned DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `asset_classes` ADD CONSTRAINT `asset_classes_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `asset_classes` ADD CONSTRAINT `asset_classes_asset_account_id_accounts_id_fk` FOREIGN KEY (`asset_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `asset_classes` ADD CONSTRAINT `asset_classes_accumulated_account_id_accounts_id_fk` FOREIGN KEY (`accumulated_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `asset_classes` ADD CONSTRAINT `asset_classes_expense_account_id_accounts_id_fk` FOREIGN KEY (`expense_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `depreciation_run_lines` ADD CONSTRAINT `depreciation_run_lines_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `depreciation_run_lines` ADD CONSTRAINT `depreciation_run_lines_run_id_depreciation_runs_id_fk` FOREIGN KEY (`run_id`) REFERENCES `depreciation_runs`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `depreciation_run_lines` ADD CONSTRAINT `depreciation_run_lines_asset_id_fixed_assets_id_fk` FOREIGN KEY (`asset_id`) REFERENCES `fixed_assets`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `depreciation_runs` ADD CONSTRAINT `depreciation_runs_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `depreciation_runs` ADD CONSTRAINT `depreciation_runs_journal_entry_id_journal_entries_id_fk` FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `depreciation_runs` ADD CONSTRAINT `depreciation_runs_void_entry_id_journal_entries_id_fk` FOREIGN KEY (`void_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `depreciation_runs` ADD CONSTRAINT `depreciation_runs_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `depreciation_runs` ADD CONSTRAINT `depreciation_runs_voided_by_users_id_fk` FOREIGN KEY (`voided_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fixed_assets` ADD CONSTRAINT `fixed_assets_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fixed_assets` ADD CONSTRAINT `fixed_assets_class_id_asset_classes_id_fk` FOREIGN KEY (`class_id`) REFERENCES `asset_classes`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fixed_assets` ADD CONSTRAINT `fixed_assets_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `depreciation_run_lines_asset_idx` ON `depreciation_run_lines` (`asset_id`);--> statement-breakpoint
CREATE INDEX `depreciation_runs_date_idx` ON `depreciation_runs` (`company_id`,`run_date`);--> statement-breakpoint
CREATE INDEX `fixed_assets_company_idx` ON `fixed_assets` (`company_id`,`class_id`);