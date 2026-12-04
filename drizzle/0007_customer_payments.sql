CREATE TABLE `customer_payments` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`payment_number` int unsigned NOT NULL,
	`status` enum('posted','void') NOT NULL DEFAULT 'posted',
	`customer_id` bigint unsigned NOT NULL,
	`payment_date` date NOT NULL,
	`deposit_account_id` bigint unsigned NOT NULL,
	`method` enum('bank_transfer','cash','card','cheque','other') NOT NULL DEFAULT 'bank_transfer',
	`reference` varchar(100),
	`notes` varchar(2000),
	`amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`journal_entry_id` bigint unsigned NOT NULL,
	`void_entry_id` bigint unsigned,
	`created_by` bigint unsigned,
	`voided_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`voided_at` datetime(3),
	CONSTRAINT `customer_payments_id` PRIMARY KEY(`id`),
	CONSTRAINT `customer_payments_company_number_uq` UNIQUE(`company_id`,`payment_number`),
	CONSTRAINT `customer_payments_amount_chk` CHECK(`customer_payments`.`amount` > 0),
	CONSTRAINT `customer_payments_status_chk` CHECK((`customer_payments`.`status` = 'posted' AND `customer_payments`.`void_entry_id` IS NULL AND `customer_payments`.`voided_at` IS NULL)
        OR (`customer_payments`.`status` = 'void' AND `customer_payments`.`void_entry_id` IS NOT NULL AND `customer_payments`.`voided_at` IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE `payment_allocations` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`payment_id` bigint unsigned NOT NULL,
	`invoice_id` bigint unsigned NOT NULL,
	`amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	CONSTRAINT `payment_allocations_id` PRIMARY KEY(`id`),
	CONSTRAINT `payment_allocations_payment_invoice_uq` UNIQUE(`payment_id`,`invoice_id`),
	CONSTRAINT `payment_allocations_amount_chk` CHECK(`payment_allocations`.`amount` > 0)
);
--> statement-breakpoint
ALTER TABLE `companies` ADD `next_payment_number` int unsigned DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `companies` ADD `default_deposit_account_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `customer_payments` ADD CONSTRAINT `customer_payments_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_payments` ADD CONSTRAINT `customer_payments_customer_id_customers_id_fk` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_payments` ADD CONSTRAINT `customer_payments_deposit_account_id_accounts_id_fk` FOREIGN KEY (`deposit_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_payments` ADD CONSTRAINT `customer_payments_journal_entry_id_journal_entries_id_fk` FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_payments` ADD CONSTRAINT `customer_payments_void_entry_id_journal_entries_id_fk` FOREIGN KEY (`void_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_payments` ADD CONSTRAINT `customer_payments_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_payments` ADD CONSTRAINT `customer_payments_voided_by_users_id_fk` FOREIGN KEY (`voided_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_allocations` ADD CONSTRAINT `payment_allocations_payment_id_customer_payments_id_fk` FOREIGN KEY (`payment_id`) REFERENCES `customer_payments`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_allocations` ADD CONSTRAINT `payment_allocations_invoice_id_invoices_id_fk` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `customer_payments_customer_idx` ON `customer_payments` (`customer_id`);--> statement-breakpoint
CREATE INDEX `payment_allocations_invoice_idx` ON `payment_allocations` (`invoice_id`);--> statement-breakpoint
ALTER TABLE `companies` ADD CONSTRAINT `companies_default_deposit_account_id_accounts_id_fk` FOREIGN KEY (`default_deposit_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
UPDATE `companies` c JOIN `accounts` a ON a.company_id = c.id AND a.code = '1020' AND a.type = 'asset' SET c.default_deposit_account_id = a.id WHERE c.default_deposit_account_id IS NULL;
