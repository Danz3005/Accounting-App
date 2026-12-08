CREATE TABLE `supplier_credit_allocations` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`credit_id` bigint unsigned NOT NULL,
	`bill_id` bigint unsigned NOT NULL,
	`amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`base_amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`source_base_amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`fx_entry_id` bigint unsigned,
	`applied_date` date NOT NULL,
	`created_by` bigint unsigned,
	CONSTRAINT `supplier_credit_allocations_id` PRIMARY KEY(`id`),
	CONSTRAINT `supplier_credit_allocations_amount_chk` CHECK(`supplier_credit_allocations`.`amount` > 0)
);
--> statement-breakpoint
CREATE TABLE `supplier_credit_lines` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`credit_id` bigint unsigned NOT NULL,
	`line_no` smallint unsigned NOT NULL,
	`description` varchar(500) NOT NULL,
	`account_id` bigint unsigned NOT NULL,
	`quantity` decimal(19,4) NOT NULL,
	`unit_price` decimal(19,4) NOT NULL,
	`tax_rate` decimal(7,4) NOT NULL DEFAULT '0.0000',
	`tax_code_id` bigint unsigned,
	`amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`tax_amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	CONSTRAINT `supplier_credit_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `supplier_credit_lines_credit_line_uq` UNIQUE(`credit_id`,`line_no`),
	CONSTRAINT `supplier_credit_lines_values_chk` CHECK(`supplier_credit_lines`.`quantity` > 0 AND `supplier_credit_lines`.`unit_price` >= 0 AND `supplier_credit_lines`.`tax_rate` >= 0 AND `supplier_credit_lines`.`tax_rate` <= 100 AND `supplier_credit_lines`.`amount` >= 0 AND `supplier_credit_lines`.`tax_amount` >= 0)
);
--> statement-breakpoint
CREATE TABLE `supplier_credits` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`supplier_id` bigint unsigned NOT NULL,
	`bill_id` bigint unsigned,
	`credit_number` int unsigned,
	`status` enum('draft','posted','void') NOT NULL DEFAULT 'draft',
	`credit_date` date NOT NULL,
	`supplier_reference` varchar(100),
	`notes` varchar(2000),
	`subtotal` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`tax_total` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`total` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`currency` char(3),
	`exchange_rate` decimal(18,8),
	`base_total` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`journal_entry_id` bigint unsigned,
	`void_entry_id` bigint unsigned,
	`posted_at` datetime(3),
	`voided_at` datetime(3),
	`created_by` bigint unsigned,
	`posted_by` bigint unsigned,
	`voided_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `supplier_credits_id` PRIMARY KEY(`id`),
	CONSTRAINT `supplier_credits_company_number_uq` UNIQUE(`company_id`,`credit_number`),
	CONSTRAINT `supplier_credits_status_chk` CHECK((`supplier_credits`.`status` = 'draft' AND `supplier_credits`.`credit_number` IS NULL AND `supplier_credits`.`journal_entry_id` IS NULL)
        OR (`supplier_credits`.`status` = 'posted' AND `supplier_credits`.`credit_number` IS NOT NULL AND `supplier_credits`.`journal_entry_id` IS NOT NULL AND `supplier_credits`.`void_entry_id` IS NULL)
        OR (`supplier_credits`.`status` = 'void' AND `supplier_credits`.`credit_number` IS NOT NULL AND `supplier_credits`.`journal_entry_id` IS NOT NULL AND `supplier_credits`.`void_entry_id` IS NOT NULL)),
	CONSTRAINT `supplier_credits_totals_chk` CHECK(`supplier_credits`.`total` = `supplier_credits`.`subtotal` + `supplier_credits`.`tax_total` AND `supplier_credits`.`subtotal` >= 0 AND `supplier_credits`.`tax_total` >= 0)
);
--> statement-breakpoint
CREATE TABLE `supplier_refunds` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`refund_number` int unsigned NOT NULL,
	`status` enum('posted','void') NOT NULL DEFAULT 'posted',
	`supplier_id` bigint unsigned NOT NULL,
	`refund_date` date NOT NULL,
	`deposit_account_id` bigint unsigned NOT NULL,
	`method` enum('bank_transfer','cash','card','cheque','other') NOT NULL DEFAULT 'bank_transfer',
	`reference` varchar(100),
	`notes` varchar(2000),
	`amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`currency` char(3),
	`exchange_rate` decimal(18,8) NOT NULL DEFAULT '1.00000000',
	`base_amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`source_base_amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`payment_id` bigint unsigned,
	`credit_id` bigint unsigned,
	`journal_entry_id` bigint unsigned NOT NULL,
	`void_entry_id` bigint unsigned,
	`created_by` bigint unsigned,
	`voided_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`voided_at` datetime(3),
	CONSTRAINT `supplier_refunds_id` PRIMARY KEY(`id`),
	CONSTRAINT `supplier_refunds_company_number_uq` UNIQUE(`company_id`,`refund_number`),
	CONSTRAINT `supplier_refunds_amount_chk` CHECK(`supplier_refunds`.`amount` > 0),
	CONSTRAINT `supplier_refunds_source_chk` CHECK((`supplier_refunds`.`payment_id` IS NULL) <> (`supplier_refunds`.`credit_id` IS NULL)),
	CONSTRAINT `supplier_refunds_status_chk` CHECK((`supplier_refunds`.`status` = 'posted' AND `supplier_refunds`.`void_entry_id` IS NULL AND `supplier_refunds`.`voided_at` IS NULL)
        OR (`supplier_refunds`.`status` = 'void' AND `supplier_refunds`.`void_entry_id` IS NOT NULL AND `supplier_refunds`.`voided_at` IS NOT NULL))
);
--> statement-breakpoint
-- The FK on payment_id needs an index: create the plain one before dropping the unique one,
-- so one payment can be applied to the same bill again later (credit applied afterwards).
CREATE INDEX `supplier_payment_allocations_payment_idx` ON `supplier_payment_allocations` (`payment_id`);--> statement-breakpoint
ALTER TABLE `supplier_payment_allocations` DROP INDEX `supplier_payment_allocations_payment_bill_uq`;--> statement-breakpoint
ALTER TABLE `tax_transactions` DROP CONSTRAINT `tax_transactions_document_chk`;--> statement-breakpoint
ALTER TABLE `companies` ADD `next_supplier_credit_number` int unsigned DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `companies` ADD `next_supplier_refund_number` int unsigned DEFAULT 1 NOT NULL;--> statement-breakpoint
-- Backfill the new allocation columns. The immutability trigger is dropped for
-- the backfill; 0021_supplier_credit_triggers.sql recreates it.
DROP TRIGGER IF EXISTS `supplier_payment_allocations_bu`;--> statement-breakpoint
ALTER TABLE `supplier_payment_allocations` ADD `source_base_amount` decimal(19,4) DEFAULT '0.0000' NOT NULL;--> statement-breakpoint
-- Until now every supplier payment was applied in full, so its allocations use
-- up exactly its base value: each takes its share, and the largest takes any
-- cent of rounding.
UPDATE `supplier_payment_allocations` a
  JOIN (
    SELECT x.id,
           x.share + IF(x.rn = 1, x.pay_base - SUM(x.share) OVER (PARTITION BY x.payment_id), 0) AS source_base
      FROM (
        SELECT al.id, al.payment_id, p.base_amount AS pay_base,
               ROUND(al.amount * p.base_amount / p.amount, 2) AS share,
               ROW_NUMBER() OVER (PARTITION BY al.payment_id ORDER BY al.amount DESC, al.id) AS rn
          FROM `supplier_payment_allocations` al
          JOIN `supplier_payments` p ON p.id = al.payment_id
      ) x
  ) s ON s.id = a.id
   SET a.source_base_amount = s.source_base;--> statement-breakpoint
ALTER TABLE `supplier_payment_allocations` ADD `fx_entry_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `supplier_payment_allocations` ADD `applied_date` date;--> statement-breakpoint
UPDATE `supplier_payment_allocations` a JOIN `supplier_payments` p ON p.id = a.payment_id SET a.applied_date = p.payment_date;--> statement-breakpoint
ALTER TABLE `supplier_payment_allocations` MODIFY COLUMN `applied_date` date NOT NULL;--> statement-breakpoint
ALTER TABLE `supplier_payment_allocations` ADD `created_by` bigint unsigned;--> statement-breakpoint
ALTER TABLE `tax_transactions` ADD `supplier_credit_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `supplier_credit_allocations` ADD CONSTRAINT `supplier_credit_allocations_credit_id_supplier_credits_id_fk` FOREIGN KEY (`credit_id`) REFERENCES `supplier_credits`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credit_allocations` ADD CONSTRAINT `supplier_credit_allocations_bill_id_bills_id_fk` FOREIGN KEY (`bill_id`) REFERENCES `bills`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credit_allocations` ADD CONSTRAINT `supplier_credit_allocations_fx_entry_id_journal_entries_id_fk` FOREIGN KEY (`fx_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credit_allocations` ADD CONSTRAINT `supplier_credit_allocations_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credit_lines` ADD CONSTRAINT `supplier_credit_lines_credit_id_supplier_credits_id_fk` FOREIGN KEY (`credit_id`) REFERENCES `supplier_credits`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credit_lines` ADD CONSTRAINT `supplier_credit_lines_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credit_lines` ADD CONSTRAINT `supplier_credit_lines_tax_code_id_tax_codes_id_fk` FOREIGN KEY (`tax_code_id`) REFERENCES `tax_codes`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credits` ADD CONSTRAINT `supplier_credits_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credits` ADD CONSTRAINT `supplier_credits_supplier_id_suppliers_id_fk` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credits` ADD CONSTRAINT `supplier_credits_bill_id_bills_id_fk` FOREIGN KEY (`bill_id`) REFERENCES `bills`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credits` ADD CONSTRAINT `supplier_credits_journal_entry_id_journal_entries_id_fk` FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credits` ADD CONSTRAINT `supplier_credits_void_entry_id_journal_entries_id_fk` FOREIGN KEY (`void_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credits` ADD CONSTRAINT `supplier_credits_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credits` ADD CONSTRAINT `supplier_credits_posted_by_users_id_fk` FOREIGN KEY (`posted_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credits` ADD CONSTRAINT `supplier_credits_voided_by_users_id_fk` FOREIGN KEY (`voided_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_refunds` ADD CONSTRAINT `supplier_refunds_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_refunds` ADD CONSTRAINT `supplier_refunds_supplier_id_suppliers_id_fk` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_refunds` ADD CONSTRAINT `supplier_refunds_deposit_account_id_accounts_id_fk` FOREIGN KEY (`deposit_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_refunds` ADD CONSTRAINT `supplier_refunds_payment_id_supplier_payments_id_fk` FOREIGN KEY (`payment_id`) REFERENCES `supplier_payments`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_refunds` ADD CONSTRAINT `supplier_refunds_credit_id_supplier_credits_id_fk` FOREIGN KEY (`credit_id`) REFERENCES `supplier_credits`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_refunds` ADD CONSTRAINT `supplier_refunds_journal_entry_id_journal_entries_id_fk` FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_refunds` ADD CONSTRAINT `supplier_refunds_void_entry_id_journal_entries_id_fk` FOREIGN KEY (`void_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_refunds` ADD CONSTRAINT `supplier_refunds_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_refunds` ADD CONSTRAINT `supplier_refunds_voided_by_users_id_fk` FOREIGN KEY (`voided_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `supplier_credit_allocations_credit_idx` ON `supplier_credit_allocations` (`credit_id`);--> statement-breakpoint
CREATE INDEX `supplier_credit_allocations_bill_idx` ON `supplier_credit_allocations` (`bill_id`);--> statement-breakpoint
CREATE INDEX `supplier_credits_company_status_idx` ON `supplier_credits` (`company_id`,`status`);--> statement-breakpoint
CREATE INDEX `supplier_credits_supplier_idx` ON `supplier_credits` (`supplier_id`);--> statement-breakpoint
CREATE INDEX `supplier_credits_bill_idx` ON `supplier_credits` (`bill_id`);--> statement-breakpoint
CREATE INDEX `supplier_refunds_supplier_idx` ON `supplier_refunds` (`supplier_id`);--> statement-breakpoint
CREATE INDEX `supplier_refunds_payment_idx` ON `supplier_refunds` (`payment_id`);--> statement-breakpoint
CREATE INDEX `supplier_refunds_credit_idx` ON `supplier_refunds` (`credit_id`);--> statement-breakpoint
ALTER TABLE `tax_transactions` ADD CONSTRAINT `tax_transactions_document_chk` CHECK ((`tax_transactions`.`invoice_id` IS NOT NULL) + (`tax_transactions`.`credit_note_id` IS NOT NULL) + (`tax_transactions`.`bill_id` IS NOT NULL) + (`tax_transactions`.`supplier_credit_id` IS NOT NULL) = 1
        AND (`tax_transactions`.`side` = 'purchase') = (`tax_transactions`.`bill_id` IS NOT NULL OR `tax_transactions`.`supplier_credit_id` IS NOT NULL));--> statement-breakpoint
ALTER TABLE `supplier_payment_allocations` ADD CONSTRAINT `supplier_payment_allocations_fx_entry_id_journal_entries_id_fk` FOREIGN KEY (`fx_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_payment_allocations` ADD CONSTRAINT `supplier_payment_allocations_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tax_transactions` ADD CONSTRAINT `tax_transactions_supplier_credit_id_supplier_credits_id_fk` FOREIGN KEY (`supplier_credit_id`) REFERENCES `supplier_credits`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `tax_transactions_supplier_credit_idx` ON `tax_transactions` (`supplier_credit_id`);