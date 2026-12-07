CREATE TABLE `tax_codes` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`code` varchar(20) NOT NULL,
	`name` varchar(100) NOT NULL,
	`rate` decimal(7,4) NOT NULL,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `tax_codes_id` PRIMARY KEY(`id`),
	CONSTRAINT `tax_codes_company_code_uq` UNIQUE(`company_id`,`code`),
	CONSTRAINT `tax_codes_rate_chk` CHECK(`tax_codes`.`rate` >= 0 AND `tax_codes`.`rate` <= 100)
);
--> statement-breakpoint
CREATE TABLE `tax_transactions` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`tax_date` date NOT NULL,
	`side` enum('sale','purchase') NOT NULL,
	`tax_code_id` bigint unsigned,
	`rate` decimal(7,4) NOT NULL,
	`net` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`tax` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`account_id` bigint unsigned,
	`journal_entry_id` bigint unsigned NOT NULL,
	`invoice_id` bigint unsigned,
	`credit_note_id` bigint unsigned,
	`bill_id` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `tax_transactions_id` PRIMARY KEY(`id`),
	CONSTRAINT `tax_transactions_rate_chk` CHECK(`tax_transactions`.`rate` >= 0 AND `tax_transactions`.`rate` <= 100),
	CONSTRAINT `tax_transactions_document_chk` CHECK((`tax_transactions`.`invoice_id` IS NOT NULL) + (`tax_transactions`.`credit_note_id` IS NOT NULL) + (`tax_transactions`.`bill_id` IS NOT NULL) = 1
        AND (`tax_transactions`.`side` = 'purchase') = (`tax_transactions`.`bill_id` IS NOT NULL)),
	CONSTRAINT `tax_transactions_account_chk` CHECK(`tax_transactions`.`tax` = 0 OR `tax_transactions`.`account_id` IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE `bill_lines` ADD `tax_code_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `credit_note_lines` ADD `tax_code_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD `tax_code_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `items` ADD `tax_code_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `recurring_invoice_lines` ADD `tax_code_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `tax_codes` ADD CONSTRAINT `tax_codes_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tax_transactions` ADD CONSTRAINT `tax_transactions_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tax_transactions` ADD CONSTRAINT `tax_transactions_tax_code_id_tax_codes_id_fk` FOREIGN KEY (`tax_code_id`) REFERENCES `tax_codes`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tax_transactions` ADD CONSTRAINT `tax_transactions_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tax_transactions` ADD CONSTRAINT `tax_transactions_journal_entry_id_journal_entries_id_fk` FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tax_transactions` ADD CONSTRAINT `tax_transactions_invoice_id_invoices_id_fk` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tax_transactions` ADD CONSTRAINT `tax_transactions_credit_note_id_credit_notes_id_fk` FOREIGN KEY (`credit_note_id`) REFERENCES `credit_notes`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tax_transactions` ADD CONSTRAINT `tax_transactions_bill_id_bills_id_fk` FOREIGN KEY (`bill_id`) REFERENCES `bills`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `tax_transactions_company_date_idx` ON `tax_transactions` (`company_id`,`tax_date`);--> statement-breakpoint
CREATE INDEX `tax_transactions_entry_idx` ON `tax_transactions` (`journal_entry_id`);--> statement-breakpoint
CREATE INDEX `tax_transactions_invoice_idx` ON `tax_transactions` (`invoice_id`);--> statement-breakpoint
CREATE INDEX `tax_transactions_credit_note_idx` ON `tax_transactions` (`credit_note_id`);--> statement-breakpoint
CREATE INDEX `tax_transactions_bill_idx` ON `tax_transactions` (`bill_id`);--> statement-breakpoint
CREATE INDEX `tax_transactions_code_idx` ON `tax_transactions` (`tax_code_id`);--> statement-breakpoint
ALTER TABLE `bill_lines` ADD CONSTRAINT `bill_lines_tax_code_id_tax_codes_id_fk` FOREIGN KEY (`tax_code_id`) REFERENCES `tax_codes`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_lines` ADD CONSTRAINT `credit_note_lines_tax_code_id_tax_codes_id_fk` FOREIGN KEY (`tax_code_id`) REFERENCES `tax_codes`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_tax_code_id_tax_codes_id_fk` FOREIGN KEY (`tax_code_id`) REFERENCES `tax_codes`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `items` ADD CONSTRAINT `items_tax_code_id_tax_codes_id_fk` FOREIGN KEY (`tax_code_id`) REFERENCES `tax_codes`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `recurring_invoice_lines` ADD CONSTRAINT `recurring_invoice_lines_tax_code_id_tax_codes_id_fk` FOREIGN KEY (`tax_code_id`) REFERENCES `tax_codes`(`id`) ON DELETE restrict ON UPDATE no action;