-- Existing rows are all in the base currency: currency stays NULL (= base) and
-- every base amount equals the amount. Posted documents are immutable (their
-- triggers refuse UPDATE), so the base columns are filled by adding them with
-- the amount as their default, then resetting the default to zero.
CREATE TABLE `company_currencies` (
	`company_id` bigint unsigned NOT NULL,
	`currency` char(3) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `company_currencies_company_id_currency_pk` PRIMARY KEY(`company_id`,`currency`)
);
--> statement-breakpoint
CREATE TABLE `exchange_rates` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`currency` char(3) NOT NULL,
	`rate_date` date NOT NULL,
	`rate` decimal(18,8) NOT NULL,
	`created_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `exchange_rates_id` PRIMARY KEY(`id`),
	CONSTRAINT `exchange_rates_uq` UNIQUE(`company_id`,`currency`,`rate_date`),
	CONSTRAINT `exchange_rates_rate_chk` CHECK(`exchange_rates`.`rate` > 0)
);
--> statement-breakpoint
CREATE TABLE `fx_revaluation_lines` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`revaluation_id` bigint unsigned NOT NULL,
	`kind` enum('receivable','payable','bank') NOT NULL,
	`currency` char(3) NOT NULL,
	`bank_account_id` bigint unsigned,
	`foreign_balance` decimal(19,4) NOT NULL,
	`rate` decimal(18,8) NOT NULL,
	`base_before` decimal(19,4) NOT NULL,
	`base_after` decimal(19,4) NOT NULL,
	`adjustment` decimal(19,4) NOT NULL,
	CONSTRAINT `fx_revaluation_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `fx_reval_lines_rate_chk` CHECK(`fx_revaluation_lines`.`rate` > 0)
);
--> statement-breakpoint
CREATE TABLE `fx_revaluations` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`revaluation_number` int unsigned NOT NULL,
	`status` enum('posted','void') NOT NULL DEFAULT 'posted',
	`revaluation_date` date NOT NULL,
	`notes` varchar(1000),
	`open_items_entry_id` bigint unsigned,
	`unwind_entry_id` bigint unsigned,
	`bank_entry_id` bigint unsigned,
	`created_by` bigint unsigned,
	`voided_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`voided_at` datetime(3),
	CONSTRAINT `fx_revaluations_id` PRIMARY KEY(`id`),
	CONSTRAINT `fx_revaluations_number_uq` UNIQUE(`company_id`,`revaluation_number`),
	CONSTRAINT `fx_revaluations_status_chk` CHECK((`fx_revaluations`.`status` = 'posted' AND `fx_revaluations`.`voided_at` IS NULL) OR (`fx_revaluations`.`status` = 'void' AND `fx_revaluations`.`voided_at` IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE `accounts` ADD `currency` char(3);--> statement-breakpoint
ALTER TABLE `bills` ADD `currency` char(3);--> statement-breakpoint
ALTER TABLE `bills` ADD `exchange_rate` decimal(18,8);--> statement-breakpoint
ALTER TABLE `bills` ADD `base_total` decimal(19,4) NOT NULL DEFAULT (`total`);--> statement-breakpoint
ALTER TABLE `bills` ALTER COLUMN `base_total` SET DEFAULT '0.0000';--> statement-breakpoint
ALTER TABLE `companies` ADD `fx_gain_loss_account_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `companies` ADD `fx_unrealised_account_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `companies` ADD `next_revaluation_number` int unsigned DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `credit_note_allocations` ADD `base_amount` decimal(19,4) NOT NULL DEFAULT (`amount`);--> statement-breakpoint
ALTER TABLE `credit_note_allocations` ALTER COLUMN `base_amount` SET DEFAULT '0.0000';--> statement-breakpoint
ALTER TABLE `credit_note_allocations` ADD `source_base_amount` decimal(19,4) NOT NULL DEFAULT (`amount`);--> statement-breakpoint
ALTER TABLE `credit_note_allocations` ALTER COLUMN `source_base_amount` SET DEFAULT '0.0000';--> statement-breakpoint
ALTER TABLE `credit_note_allocations` ADD `fx_entry_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD `currency` char(3);--> statement-breakpoint
ALTER TABLE `credit_notes` ADD `exchange_rate` decimal(18,8);--> statement-breakpoint
ALTER TABLE `credit_notes` ADD `base_total` decimal(19,4) NOT NULL DEFAULT (`total`);--> statement-breakpoint
ALTER TABLE `credit_notes` ALTER COLUMN `base_total` SET DEFAULT '0.0000';--> statement-breakpoint
ALTER TABLE `customer_payments` ADD `currency` char(3);--> statement-breakpoint
ALTER TABLE `customer_payments` ADD `exchange_rate` decimal(18,8) DEFAULT '1.00000000' NOT NULL;--> statement-breakpoint
ALTER TABLE `customer_payments` ADD `base_amount` decimal(19,4) NOT NULL DEFAULT (`amount`);--> statement-breakpoint
ALTER TABLE `customer_payments` ALTER COLUMN `base_amount` SET DEFAULT '0.0000';--> statement-breakpoint
ALTER TABLE `customer_refunds` ADD `currency` char(3);--> statement-breakpoint
ALTER TABLE `customer_refunds` ADD `exchange_rate` decimal(18,8) DEFAULT '1.00000000' NOT NULL;--> statement-breakpoint
ALTER TABLE `customer_refunds` ADD `base_amount` decimal(19,4) NOT NULL DEFAULT (`amount`);--> statement-breakpoint
ALTER TABLE `customer_refunds` ALTER COLUMN `base_amount` SET DEFAULT '0.0000';--> statement-breakpoint
ALTER TABLE `customer_refunds` ADD `source_base_amount` decimal(19,4) NOT NULL DEFAULT (`amount`);--> statement-breakpoint
ALTER TABLE `customer_refunds` ALTER COLUMN `source_base_amount` SET DEFAULT '0.0000';--> statement-breakpoint
ALTER TABLE `customers` ADD `currency` char(3);--> statement-breakpoint
ALTER TABLE `invoices` ADD `currency` char(3);--> statement-breakpoint
ALTER TABLE `invoices` ADD `exchange_rate` decimal(18,8);--> statement-breakpoint
ALTER TABLE `invoices` ADD `base_total` decimal(19,4) NOT NULL DEFAULT (`total`);--> statement-breakpoint
ALTER TABLE `invoices` ALTER COLUMN `base_total` SET DEFAULT '0.0000';--> statement-breakpoint
ALTER TABLE `journal_lines` ADD `currency` char(3);--> statement-breakpoint
ALTER TABLE `journal_lines` ADD `foreign_amount` decimal(19,4);--> statement-breakpoint
ALTER TABLE `payment_allocations` ADD `base_amount` decimal(19,4) NOT NULL DEFAULT (`amount`);--> statement-breakpoint
ALTER TABLE `payment_allocations` ALTER COLUMN `base_amount` SET DEFAULT '0.0000';--> statement-breakpoint
ALTER TABLE `payment_allocations` ADD `source_base_amount` decimal(19,4) NOT NULL DEFAULT (`amount`);--> statement-breakpoint
ALTER TABLE `payment_allocations` ALTER COLUMN `source_base_amount` SET DEFAULT '0.0000';--> statement-breakpoint
ALTER TABLE `payment_allocations` ADD `fx_entry_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `stock_receipt_lines` ADD `base_amount` decimal(19,4) NOT NULL DEFAULT (`amount`);--> statement-breakpoint
ALTER TABLE `stock_receipt_lines` ALTER COLUMN `base_amount` SET DEFAULT '0.0000';--> statement-breakpoint
ALTER TABLE `stock_receipts` ADD `currency` char(3);--> statement-breakpoint
ALTER TABLE `stock_receipts` ADD `exchange_rate` decimal(18,8);--> statement-breakpoint
ALTER TABLE `stock_receipts` ADD `base_total` decimal(19,4) NOT NULL DEFAULT (`total`);--> statement-breakpoint
ALTER TABLE `stock_receipts` ALTER COLUMN `base_total` SET DEFAULT '0.0000';--> statement-breakpoint
ALTER TABLE `supplier_payment_allocations` ADD `base_amount` decimal(19,4) NOT NULL DEFAULT (`amount`);--> statement-breakpoint
ALTER TABLE `supplier_payment_allocations` ALTER COLUMN `base_amount` SET DEFAULT '0.0000';--> statement-breakpoint
ALTER TABLE `supplier_payments` ADD `currency` char(3);--> statement-breakpoint
ALTER TABLE `supplier_payments` ADD `exchange_rate` decimal(18,8) DEFAULT '1.00000000' NOT NULL;--> statement-breakpoint
ALTER TABLE `supplier_payments` ADD `base_amount` decimal(19,4) NOT NULL DEFAULT (`amount`);--> statement-breakpoint
ALTER TABLE `supplier_payments` ALTER COLUMN `base_amount` SET DEFAULT '0.0000';--> statement-breakpoint
ALTER TABLE `suppliers` ADD `currency` char(3);--> statement-breakpoint
ALTER TABLE `company_currencies` ADD CONSTRAINT `company_currencies_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `exchange_rates` ADD CONSTRAINT `exchange_rates_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `exchange_rates` ADD CONSTRAINT `exchange_rates_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `exchange_rates` ADD CONSTRAINT `exchange_rates_currency_fk` FOREIGN KEY (`company_id`,`currency`) REFERENCES `company_currencies`(`company_id`,`currency`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fx_revaluation_lines` ADD CONSTRAINT `fx_revaluation_lines_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fx_revaluation_lines` ADD CONSTRAINT `fx_reval_lines_reval_fk` FOREIGN KEY (`revaluation_id`) REFERENCES `fx_revaluations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fx_revaluation_lines` ADD CONSTRAINT `fx_reval_lines_bank_fk` FOREIGN KEY (`bank_account_id`) REFERENCES `bank_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fx_revaluations` ADD CONSTRAINT `fx_revaluations_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fx_revaluations` ADD CONSTRAINT `fx_revaluations_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fx_revaluations` ADD CONSTRAINT `fx_revaluations_voided_by_users_id_fk` FOREIGN KEY (`voided_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fx_revaluations` ADD CONSTRAINT `fx_reval_open_entry_fk` FOREIGN KEY (`open_items_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fx_revaluations` ADD CONSTRAINT `fx_reval_unwind_entry_fk` FOREIGN KEY (`unwind_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fx_revaluations` ADD CONSTRAINT `fx_reval_bank_entry_fk` FOREIGN KEY (`bank_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `fx_reval_lines_reval_idx` ON `fx_revaluation_lines` (`revaluation_id`);--> statement-breakpoint
CREATE INDEX `fx_revaluations_date_idx` ON `fx_revaluations` (`company_id`,`revaluation_date`);--> statement-breakpoint
ALTER TABLE `journal_lines` ADD CONSTRAINT `journal_lines_foreign_chk` CHECK ((`journal_lines`.`currency` IS NULL AND `journal_lines`.`foreign_amount` IS NULL) OR (`journal_lines`.`currency` IS NOT NULL AND COALESCE(`journal_lines`.`foreign_amount`, -1) >= 0));--> statement-breakpoint
ALTER TABLE `companies` ADD CONSTRAINT `companies_fx_gain_loss_account_id_accounts_id_fk` FOREIGN KEY (`fx_gain_loss_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `companies` ADD CONSTRAINT `companies_fx_unrealised_account_id_accounts_id_fk` FOREIGN KEY (`fx_unrealised_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_allocations` ADD CONSTRAINT `credit_note_allocations_fx_entry_id_journal_entries_id_fk` FOREIGN KEY (`fx_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_allocations` ADD CONSTRAINT `payment_allocations_fx_entry_id_journal_entries_id_fk` FOREIGN KEY (`fx_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;