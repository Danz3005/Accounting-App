CREATE TABLE `credit_note_allocations` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`credit_note_id` bigint unsigned NOT NULL,
	`invoice_id` bigint unsigned NOT NULL,
	`amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`applied_date` date NOT NULL,
	`created_by` bigint unsigned,
	CONSTRAINT `credit_note_allocations_id` PRIMARY KEY(`id`),
	CONSTRAINT `credit_note_allocations_amount_chk` CHECK(`credit_note_allocations`.`amount` > 0)
);
--> statement-breakpoint
CREATE TABLE `credit_note_lines` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`credit_note_id` bigint unsigned NOT NULL,
	`line_no` smallint unsigned NOT NULL,
	`description` varchar(500) NOT NULL,
	`quantity` decimal(19,4) NOT NULL,
	`unit_price` decimal(19,4) NOT NULL,
	`tax_rate` decimal(7,4) NOT NULL DEFAULT '0.0000',
	`amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`tax_amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`revenue_account_id` bigint unsigned NOT NULL,
	`item_id` bigint unsigned,
	`return_to_stock` boolean NOT NULL DEFAULT false,
	CONSTRAINT `credit_note_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `credit_note_lines_note_line_uq` UNIQUE(`credit_note_id`,`line_no`),
	CONSTRAINT `credit_note_lines_values_chk` CHECK(`credit_note_lines`.`quantity` > 0 AND `credit_note_lines`.`unit_price` >= 0 AND `credit_note_lines`.`tax_rate` >= 0 AND `credit_note_lines`.`tax_rate` <= 100 AND `credit_note_lines`.`amount` >= 0 AND `credit_note_lines`.`tax_amount` >= 0)
);
--> statement-breakpoint
CREATE TABLE `credit_notes` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`customer_id` bigint unsigned NOT NULL,
	`invoice_id` bigint unsigned,
	`credit_note_number` int unsigned,
	`status` enum('draft','issued','void') NOT NULL DEFAULT 'draft',
	`issue_date` date NOT NULL,
	`reference` varchar(100),
	`notes` varchar(2000),
	`location_id` bigint unsigned,
	`subtotal` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`tax_total` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`total` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`journal_entry_id` bigint unsigned,
	`void_entry_id` bigint unsigned,
	`issued_at` datetime(3),
	`voided_at` datetime(3),
	`created_by` bigint unsigned,
	`issued_by` bigint unsigned,
	`voided_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `credit_notes_id` PRIMARY KEY(`id`),
	CONSTRAINT `credit_notes_company_number_uq` UNIQUE(`company_id`,`credit_note_number`),
	CONSTRAINT `credit_notes_status_chk` CHECK((`credit_notes`.`status` = 'draft' AND `credit_notes`.`credit_note_number` IS NULL AND `credit_notes`.`journal_entry_id` IS NULL)
        OR (`credit_notes`.`status` = 'issued' AND `credit_notes`.`credit_note_number` IS NOT NULL AND `credit_notes`.`journal_entry_id` IS NOT NULL AND `credit_notes`.`void_entry_id` IS NULL)
        OR (`credit_notes`.`status` = 'void' AND `credit_notes`.`credit_note_number` IS NOT NULL AND `credit_notes`.`journal_entry_id` IS NOT NULL AND `credit_notes`.`void_entry_id` IS NOT NULL)),
	CONSTRAINT `credit_notes_totals_chk` CHECK(`credit_notes`.`total` = `credit_notes`.`subtotal` + `credit_notes`.`tax_total` AND `credit_notes`.`subtotal` >= 0 AND `credit_notes`.`tax_total` >= 0)
);
--> statement-breakpoint
CREATE TABLE `customer_refunds` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`refund_number` int unsigned NOT NULL,
	`status` enum('posted','void') NOT NULL DEFAULT 'posted',
	`customer_id` bigint unsigned NOT NULL,
	`refund_date` date NOT NULL,
	`paid_from_account_id` bigint unsigned NOT NULL,
	`method` enum('bank_transfer','cash','card','cheque','other') NOT NULL DEFAULT 'bank_transfer',
	`reference` varchar(100),
	`notes` varchar(2000),
	`amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`payment_id` bigint unsigned,
	`credit_note_id` bigint unsigned,
	`journal_entry_id` bigint unsigned NOT NULL,
	`void_entry_id` bigint unsigned,
	`created_by` bigint unsigned,
	`voided_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`voided_at` datetime(3),
	CONSTRAINT `customer_refunds_id` PRIMARY KEY(`id`),
	CONSTRAINT `customer_refunds_company_number_uq` UNIQUE(`company_id`,`refund_number`),
	CONSTRAINT `customer_refunds_amount_chk` CHECK(`customer_refunds`.`amount` > 0),
	CONSTRAINT `customer_refunds_source_chk` CHECK((`customer_refunds`.`payment_id` IS NULL) <> (`customer_refunds`.`credit_note_id` IS NULL)),
	CONSTRAINT `customer_refunds_status_chk` CHECK((`customer_refunds`.`status` = 'posted' AND `customer_refunds`.`void_entry_id` IS NULL AND `customer_refunds`.`voided_at` IS NULL)
        OR (`customer_refunds`.`status` = 'void' AND `customer_refunds`.`void_entry_id` IS NOT NULL AND `customer_refunds`.`voided_at` IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE `document_emails` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`invoice_id` bigint unsigned,
	`credit_note_id` bigint unsigned,
	`to_addresses` varchar(1300) NOT NULL,
	`subject` varchar(200) NOT NULL,
	`message` varchar(5000) NOT NULL,
	`status` enum('sent','failed') NOT NULL,
	`error` varchar(1000),
	`message_id` varchar(255),
	`sent_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `document_emails_id` PRIMARY KEY(`id`),
	CONSTRAINT `document_emails_document_chk` CHECK((`document_emails`.`invoice_id` IS NULL) <> (`document_emails`.`credit_note_id` IS NULL))
);
--> statement-breakpoint
CREATE TABLE `recurring_invoice_lines` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`recurring_invoice_id` bigint unsigned NOT NULL,
	`line_no` smallint unsigned NOT NULL,
	`description` varchar(500) NOT NULL,
	`quantity` decimal(19,4) NOT NULL,
	`unit_price` decimal(19,4) NOT NULL,
	`tax_rate` decimal(7,4) NOT NULL DEFAULT '0.0000',
	`revenue_account_id` bigint unsigned NOT NULL,
	`item_id` bigint unsigned,
	CONSTRAINT `recurring_invoice_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `recurring_invoice_lines_line_uq` UNIQUE(`recurring_invoice_id`,`line_no`),
	CONSTRAINT `recurring_invoice_lines_values_chk` CHECK(`recurring_invoice_lines`.`quantity` > 0 AND `recurring_invoice_lines`.`unit_price` >= 0 AND `recurring_invoice_lines`.`tax_rate` >= 0 AND `recurring_invoice_lines`.`tax_rate` <= 100)
);
--> statement-breakpoint
CREATE TABLE `recurring_invoices` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`customer_id` bigint unsigned NOT NULL,
	`name` varchar(200) NOT NULL,
	`frequency` enum('weekly','monthly','quarterly','yearly') NOT NULL DEFAULT 'monthly',
	`interval_count` smallint unsigned NOT NULL DEFAULT 1,
	`start_date` date NOT NULL,
	`end_date` date,
	`runs_created` int unsigned NOT NULL DEFAULT 0,
	`next_date` date,
	`status` enum('active','paused','finished') NOT NULL DEFAULT 'active',
	`due_days` smallint unsigned NOT NULL DEFAULT 30,
	`reference` varchar(100),
	`notes` varchar(2000),
	`location_id` bigint unsigned,
	`created_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `recurring_invoices_id` PRIMARY KEY(`id`),
	CONSTRAINT `recurring_invoices_interval_chk` CHECK(`recurring_invoices`.`interval_count` BETWEEN 1 AND 52),
	CONSTRAINT `recurring_invoices_dates_chk` CHECK(`recurring_invoices`.`end_date` IS NULL OR `recurring_invoices`.`end_date` >= `recurring_invoices`.`start_date`),
	CONSTRAINT `recurring_invoices_due_chk` CHECK(`recurring_invoices`.`due_days` <= 365)
);
--> statement-breakpoint
-- The FK on payment_id needs an index: create the plain one before dropping the unique one,
-- so one payment can be applied to the same invoice again later (credit applied afterwards).
CREATE INDEX `payment_allocations_payment_idx` ON `payment_allocations` (`payment_id`);--> statement-breakpoint
ALTER TABLE `payment_allocations` DROP INDEX `payment_allocations_payment_invoice_uq`;--> statement-breakpoint
ALTER TABLE `stock_moves` MODIFY COLUMN `kind` enum('receipt','receipt_void','sale','sale_void','adjustment','transfer_out','transfer_in','return','return_void') NOT NULL;--> statement-breakpoint
ALTER TABLE `companies` ADD `next_credit_note_number` int unsigned DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `companies` ADD `next_refund_number` int unsigned DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `invoices` ADD `recurring_invoice_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `invoices` ADD `recurring_date` date;--> statement-breakpoint
-- Backfill applied_date with the payment date. The immutability trigger is
-- dropped for the backfill; 0013_credit_triggers.sql recreates it.
DROP TRIGGER IF EXISTS `payment_allocations_bu`;--> statement-breakpoint
ALTER TABLE `payment_allocations` ADD `applied_date` date;--> statement-breakpoint
UPDATE `payment_allocations` pa JOIN `customer_payments` cp ON cp.id = pa.payment_id SET pa.applied_date = cp.payment_date;--> statement-breakpoint
ALTER TABLE `payment_allocations` MODIFY COLUMN `applied_date` date NOT NULL;--> statement-breakpoint
ALTER TABLE `payment_allocations` ADD `created_by` bigint unsigned;--> statement-breakpoint
ALTER TABLE `stock_moves` ADD `credit_note_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_recurring_run_uq` UNIQUE(`recurring_invoice_id`,`recurring_date`);--> statement-breakpoint
ALTER TABLE `credit_note_allocations` ADD CONSTRAINT `credit_note_allocations_credit_note_id_credit_notes_id_fk` FOREIGN KEY (`credit_note_id`) REFERENCES `credit_notes`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_allocations` ADD CONSTRAINT `credit_note_allocations_invoice_id_invoices_id_fk` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_allocations` ADD CONSTRAINT `credit_note_allocations_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_lines` ADD CONSTRAINT `credit_note_lines_credit_note_id_credit_notes_id_fk` FOREIGN KEY (`credit_note_id`) REFERENCES `credit_notes`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_lines` ADD CONSTRAINT `credit_note_lines_revenue_account_id_accounts_id_fk` FOREIGN KEY (`revenue_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_lines` ADD CONSTRAINT `credit_note_lines_item_id_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_customer_id_customers_id_fk` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_invoice_id_invoices_id_fk` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_location_id_locations_id_fk` FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_journal_entry_id_journal_entries_id_fk` FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_void_entry_id_journal_entries_id_fk` FOREIGN KEY (`void_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_issued_by_users_id_fk` FOREIGN KEY (`issued_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_voided_by_users_id_fk` FOREIGN KEY (`voided_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_refunds` ADD CONSTRAINT `customer_refunds_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_refunds` ADD CONSTRAINT `customer_refunds_customer_id_customers_id_fk` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_refunds` ADD CONSTRAINT `customer_refunds_paid_from_account_id_accounts_id_fk` FOREIGN KEY (`paid_from_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_refunds` ADD CONSTRAINT `customer_refunds_payment_id_customer_payments_id_fk` FOREIGN KEY (`payment_id`) REFERENCES `customer_payments`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_refunds` ADD CONSTRAINT `customer_refunds_credit_note_id_credit_notes_id_fk` FOREIGN KEY (`credit_note_id`) REFERENCES `credit_notes`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_refunds` ADD CONSTRAINT `customer_refunds_journal_entry_id_journal_entries_id_fk` FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_refunds` ADD CONSTRAINT `customer_refunds_void_entry_id_journal_entries_id_fk` FOREIGN KEY (`void_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_refunds` ADD CONSTRAINT `customer_refunds_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_refunds` ADD CONSTRAINT `customer_refunds_voided_by_users_id_fk` FOREIGN KEY (`voided_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `document_emails` ADD CONSTRAINT `document_emails_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `document_emails` ADD CONSTRAINT `document_emails_invoice_id_invoices_id_fk` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `document_emails` ADD CONSTRAINT `document_emails_credit_note_id_credit_notes_id_fk` FOREIGN KEY (`credit_note_id`) REFERENCES `credit_notes`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `document_emails` ADD CONSTRAINT `document_emails_sent_by_users_id_fk` FOREIGN KEY (`sent_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `recurring_invoice_lines` ADD CONSTRAINT `recurring_invoice_lines_revenue_account_id_accounts_id_fk` FOREIGN KEY (`revenue_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `recurring_invoice_lines` ADD CONSTRAINT `recurring_invoice_lines_item_id_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `recurring_invoice_lines` ADD CONSTRAINT `recurring_invoice_lines_schedule_fk` FOREIGN KEY (`recurring_invoice_id`) REFERENCES `recurring_invoices`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `recurring_invoices` ADD CONSTRAINT `recurring_invoices_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `recurring_invoices` ADD CONSTRAINT `recurring_invoices_customer_id_customers_id_fk` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `recurring_invoices` ADD CONSTRAINT `recurring_invoices_location_id_locations_id_fk` FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `recurring_invoices` ADD CONSTRAINT `recurring_invoices_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `credit_note_allocations_note_idx` ON `credit_note_allocations` (`credit_note_id`);--> statement-breakpoint
CREATE INDEX `credit_note_allocations_invoice_idx` ON `credit_note_allocations` (`invoice_id`);--> statement-breakpoint
CREATE INDEX `credit_notes_company_status_idx` ON `credit_notes` (`company_id`,`status`);--> statement-breakpoint
CREATE INDEX `credit_notes_customer_idx` ON `credit_notes` (`customer_id`);--> statement-breakpoint
CREATE INDEX `credit_notes_invoice_idx` ON `credit_notes` (`invoice_id`);--> statement-breakpoint
CREATE INDEX `customer_refunds_customer_idx` ON `customer_refunds` (`customer_id`);--> statement-breakpoint
CREATE INDEX `customer_refunds_payment_idx` ON `customer_refunds` (`payment_id`);--> statement-breakpoint
CREATE INDEX `customer_refunds_credit_note_idx` ON `customer_refunds` (`credit_note_id`);--> statement-breakpoint
CREATE INDEX `document_emails_invoice_idx` ON `document_emails` (`invoice_id`);--> statement-breakpoint
CREATE INDEX `document_emails_credit_note_idx` ON `document_emails` (`credit_note_id`);--> statement-breakpoint
CREATE INDEX `recurring_invoices_company_next_idx` ON `recurring_invoices` (`company_id`,`status`,`next_date`);--> statement-breakpoint
CREATE INDEX `recurring_invoices_customer_idx` ON `recurring_invoices` (`customer_id`);--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_recurring_invoice_id_recurring_invoices_id_fk` FOREIGN KEY (`recurring_invoice_id`) REFERENCES `recurring_invoices`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_allocations` ADD CONSTRAINT `payment_allocations_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_moves` ADD CONSTRAINT `stock_moves_credit_note_id_credit_notes_id_fk` FOREIGN KEY (`credit_note_id`) REFERENCES `credit_notes`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `stock_moves_credit_note_idx` ON `stock_moves` (`credit_note_id`);