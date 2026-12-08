CREATE TABLE `opening_balances` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`status` enum('posted','void') NOT NULL DEFAULT 'posted',
	`opening_date` date NOT NULL,
	`notes` varchar(1000),
	`journal_entry_id` bigint unsigned NOT NULL,
	`void_entry_id` bigint unsigned,
	`created_by` bigint unsigned,
	`voided_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`voided_at` datetime(3),
	CONSTRAINT `opening_balances_id` PRIMARY KEY(`id`),
	CONSTRAINT `opening_balances_entry_uq` UNIQUE(`journal_entry_id`),
	CONSTRAINT `opening_balances_status_chk` CHECK((`opening_balances`.`status` = 'posted' AND `opening_balances`.`void_entry_id` IS NULL) OR (`opening_balances`.`status` = 'void' AND `opening_balances`.`void_entry_id` IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE `bills` DROP CONSTRAINT `bills_dates_chk`;--> statement-breakpoint
ALTER TABLE `invoices` DROP CONSTRAINT `invoices_dates_chk`;--> statement-breakpoint
ALTER TABLE `bills` ADD `is_opening` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `companies` ADD `opening_balance_account_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD `is_opening` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `invoices` ADD `is_opening` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `supplier_credits` ADD `is_opening` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `opening_balances` ADD CONSTRAINT `opening_balances_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `opening_balances` ADD CONSTRAINT `opening_balances_journal_entry_id_journal_entries_id_fk` FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `opening_balances` ADD CONSTRAINT `opening_balances_void_entry_id_journal_entries_id_fk` FOREIGN KEY (`void_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `opening_balances` ADD CONSTRAINT `opening_balances_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `opening_balances` ADD CONSTRAINT `opening_balances_voided_by_users_id_fk` FOREIGN KEY (`voided_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `opening_balances_company_idx` ON `opening_balances` (`company_id`,`opening_date`);--> statement-breakpoint
ALTER TABLE `bills` ADD CONSTRAINT `bills_dates_chk` CHECK (`bills`.`due_date` >= `bills`.`bill_date` OR `bills`.`is_opening`);--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_dates_chk` CHECK (`invoices`.`due_date` >= `invoices`.`issue_date` OR `invoices`.`is_opening`);--> statement-breakpoint
ALTER TABLE `companies` ADD CONSTRAINT `companies_opening_balance_account_id_accounts_id_fk` FOREIGN KEY (`opening_balance_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;