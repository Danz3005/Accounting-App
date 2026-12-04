CREATE TABLE `bill_lines` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`bill_id` bigint unsigned NOT NULL,
	`line_no` smallint unsigned NOT NULL,
	`description` varchar(500) NOT NULL,
	`account_id` bigint unsigned NOT NULL,
	`quantity` decimal(19,4) NOT NULL,
	`unit_price` decimal(19,4) NOT NULL,
	`tax_rate` decimal(7,4) NOT NULL DEFAULT '0.0000',
	`amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`tax_amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	CONSTRAINT `bill_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `bill_lines_bill_line_uq` UNIQUE(`bill_id`,`line_no`),
	CONSTRAINT `bill_lines_values_chk` CHECK(`bill_lines`.`quantity` > 0 AND `bill_lines`.`unit_price` >= 0 AND `bill_lines`.`tax_rate` >= 0 AND `bill_lines`.`tax_rate` <= 100 AND `bill_lines`.`amount` >= 0 AND `bill_lines`.`tax_amount` >= 0)
);
--> statement-breakpoint
CREATE TABLE `bills` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`bill_number` int unsigned,
	`status` enum('draft','posted','void') NOT NULL DEFAULT 'draft',
	`supplier_id` bigint unsigned NOT NULL,
	`bill_date` date NOT NULL,
	`due_date` date NOT NULL,
	`supplier_reference` varchar(100),
	`notes` varchar(2000),
	`subtotal` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`tax_total` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`total` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`receipt_id` bigint unsigned,
	`journal_entry_id` bigint unsigned,
	`void_entry_id` bigint unsigned,
	`posted_at` datetime(3),
	`voided_at` datetime(3),
	`created_by` bigint unsigned,
	`posted_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bills_id` PRIMARY KEY(`id`),
	CONSTRAINT `bills_company_number_uq` UNIQUE(`company_id`,`bill_number`),
	CONSTRAINT `bills_receipt_uq` UNIQUE(`receipt_id`),
	CONSTRAINT `bills_dates_chk` CHECK(`bills`.`due_date` >= `bills`.`bill_date`),
	CONSTRAINT `bills_status_chk` CHECK((`bills`.`status` = 'draft' AND `bills`.`bill_number` IS NULL AND `bills`.`journal_entry_id` IS NULL AND `bills`.`receipt_id` IS NULL)
        OR (`bills`.`status` = 'posted' AND `bills`.`bill_number` IS NOT NULL AND `bills`.`journal_entry_id` IS NOT NULL AND `bills`.`void_entry_id` IS NULL)
        OR (`bills`.`status` = 'void' AND `bills`.`bill_number` IS NOT NULL AND `bills`.`journal_entry_id` IS NOT NULL AND `bills`.`void_entry_id` IS NOT NULL)),
	CONSTRAINT `bills_totals_chk` CHECK(`bills`.`total` = `bills`.`subtotal` + `bills`.`tax_total` AND `bills`.`subtotal` >= 0 AND `bills`.`tax_total` >= 0)
);
--> statement-breakpoint
CREATE TABLE `supplier_payment_allocations` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`payment_id` bigint unsigned NOT NULL,
	`bill_id` bigint unsigned NOT NULL,
	`amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	CONSTRAINT `supplier_payment_allocations_id` PRIMARY KEY(`id`),
	CONSTRAINT `supplier_payment_allocations_payment_bill_uq` UNIQUE(`payment_id`,`bill_id`),
	CONSTRAINT `supplier_payment_allocations_amount_chk` CHECK(`supplier_payment_allocations`.`amount` > 0)
);
--> statement-breakpoint
CREATE TABLE `supplier_payments` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`payment_number` int unsigned NOT NULL,
	`status` enum('posted','void') NOT NULL DEFAULT 'posted',
	`supplier_id` bigint unsigned NOT NULL,
	`payment_date` date NOT NULL,
	`paid_from_account_id` bigint unsigned NOT NULL,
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
	CONSTRAINT `supplier_payments_id` PRIMARY KEY(`id`),
	CONSTRAINT `supplier_payments_company_number_uq` UNIQUE(`company_id`,`payment_number`),
	CONSTRAINT `supplier_payments_amount_chk` CHECK(`supplier_payments`.`amount` > 0),
	CONSTRAINT `supplier_payments_status_chk` CHECK((`supplier_payments`.`status` = 'posted' AND `supplier_payments`.`void_entry_id` IS NULL AND `supplier_payments`.`voided_at` IS NULL)
        OR (`supplier_payments`.`status` = 'void' AND `supplier_payments`.`void_entry_id` IS NOT NULL AND `supplier_payments`.`voided_at` IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE `companies` ADD `next_bill_number` int unsigned DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `companies` ADD `next_supplier_payment_number` int unsigned DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `companies` ADD `default_payment_account_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `suppliers` ADD `payment_terms_days` smallint unsigned DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE `bill_lines` ADD CONSTRAINT `bill_lines_bill_id_bills_id_fk` FOREIGN KEY (`bill_id`) REFERENCES `bills`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bill_lines` ADD CONSTRAINT `bill_lines_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bills` ADD CONSTRAINT `bills_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bills` ADD CONSTRAINT `bills_supplier_id_suppliers_id_fk` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bills` ADD CONSTRAINT `bills_receipt_id_stock_receipts_id_fk` FOREIGN KEY (`receipt_id`) REFERENCES `stock_receipts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bills` ADD CONSTRAINT `bills_journal_entry_id_journal_entries_id_fk` FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bills` ADD CONSTRAINT `bills_void_entry_id_journal_entries_id_fk` FOREIGN KEY (`void_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bills` ADD CONSTRAINT `bills_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bills` ADD CONSTRAINT `bills_posted_by_users_id_fk` FOREIGN KEY (`posted_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_payment_allocations` ADD CONSTRAINT `supplier_payment_allocations_payment_id_supplier_payments_id_fk` FOREIGN KEY (`payment_id`) REFERENCES `supplier_payments`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_payment_allocations` ADD CONSTRAINT `supplier_payment_allocations_bill_id_bills_id_fk` FOREIGN KEY (`bill_id`) REFERENCES `bills`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_payments` ADD CONSTRAINT `supplier_payments_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_payments` ADD CONSTRAINT `supplier_payments_supplier_id_suppliers_id_fk` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_payments` ADD CONSTRAINT `supplier_payments_paid_from_account_id_accounts_id_fk` FOREIGN KEY (`paid_from_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_payments` ADD CONSTRAINT `supplier_payments_journal_entry_id_journal_entries_id_fk` FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_payments` ADD CONSTRAINT `supplier_payments_void_entry_id_journal_entries_id_fk` FOREIGN KEY (`void_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_payments` ADD CONSTRAINT `supplier_payments_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_payments` ADD CONSTRAINT `supplier_payments_voided_by_users_id_fk` FOREIGN KEY (`voided_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `bills_company_status_idx` ON `bills` (`company_id`,`status`);--> statement-breakpoint
CREATE INDEX `bills_supplier_idx` ON `bills` (`supplier_id`);--> statement-breakpoint
CREATE INDEX `supplier_payment_allocations_bill_idx` ON `supplier_payment_allocations` (`bill_id`);--> statement-breakpoint
CREATE INDEX `supplier_payments_supplier_idx` ON `supplier_payments` (`supplier_id`);--> statement-breakpoint
ALTER TABLE `companies` ADD CONSTRAINT `companies_default_payment_account_id_accounts_id_fk` FOREIGN KEY (`default_payment_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- Purchasing settings for existing companies: pay suppliers from the starter
-- chart's bank account (1020); Accounts Payable is the starter 2010 if unset.
UPDATE `companies` c JOIN `accounts` a ON a.company_id = c.id AND a.code = '1020' AND a.type = 'asset' AND a.is_postable = 1
   SET c.default_payment_account_id = a.id WHERE c.default_payment_account_id IS NULL;
--> statement-breakpoint
UPDATE `companies` c JOIN `accounts` a ON a.company_id = c.id AND a.code = '2010' AND a.type = 'liability' AND a.is_postable = 1
   SET c.payable_account_id = a.id WHERE c.payable_account_id IS NULL;
--> statement-breakpoint
-- Every stock receipt already posted on Accounts Payable becomes a bill that
-- shares its journal entry (void receipts give void bills), numbered in
-- receipt order. Runs before the purchasing triggers exist.
INSERT INTO `bills` (`company_id`, `bill_number`, `status`, `supplier_id`, `bill_date`, `due_date`,
                     `supplier_reference`, `notes`, `subtotal`, `tax_total`, `total`, `receipt_id`,
                     `journal_entry_id`, `void_entry_id`, `posted_at`, `voided_at`, `created_by`, `posted_by`)
SELECT r.company_id,
       ROW_NUMBER() OVER (PARTITION BY r.company_id ORDER BY r.receipt_date, r.receipt_number),
       r.status, r.supplier_id, r.receipt_date,
       DATE_ADD(r.receipt_date, INTERVAL COALESCE(s.payment_terms_days, 30) DAY),
       r.reference, NULL, r.total, 0, r.total, r.id,
       r.journal_entry_id, r.void_entry_id, r.posted_at, r.voided_at, r.created_by, r.posted_by
  FROM `stock_receipts` r
  JOIN `companies` c ON c.id = r.company_id
  JOIN `suppliers` s ON s.id = r.supplier_id
 WHERE r.status IN ('posted', 'void') AND r.credit_account_id = c.payable_account_id;
--> statement-breakpoint
UPDATE `companies` c
   SET c.next_bill_number = 1 + (SELECT COUNT(*) FROM `bills` b WHERE b.company_id = c.id);
