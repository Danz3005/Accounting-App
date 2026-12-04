CREATE TABLE `customers` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`name` varchar(200) NOT NULL,
	`email` varchar(254),
	`phone` varchar(50),
	`address` varchar(1000),
	`tax_id` varchar(50),
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `customers_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `invoice_lines` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`invoice_id` bigint unsigned NOT NULL,
	`line_no` smallint unsigned NOT NULL,
	`description` varchar(500) NOT NULL,
	`quantity` decimal(19,4) NOT NULL,
	`unit_price` decimal(19,4) NOT NULL,
	`tax_rate` decimal(7,4) NOT NULL DEFAULT '0.0000',
	`amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`tax_amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`revenue_account_id` bigint unsigned NOT NULL,
	CONSTRAINT `invoice_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `invoice_lines_invoice_line_uq` UNIQUE(`invoice_id`,`line_no`),
	CONSTRAINT `invoice_lines_values_chk` CHECK(`invoice_lines`.`quantity` > 0 AND `invoice_lines`.`unit_price` >= 0 AND `invoice_lines`.`tax_rate` >= 0 AND `invoice_lines`.`tax_rate` <= 100 AND `invoice_lines`.`amount` >= 0 AND `invoice_lines`.`tax_amount` >= 0)
);
--> statement-breakpoint
CREATE TABLE `invoices` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`customer_id` bigint unsigned NOT NULL,
	`invoice_number` int unsigned,
	`status` enum('draft','issued','void') NOT NULL DEFAULT 'draft',
	`issue_date` date NOT NULL,
	`due_date` date NOT NULL,
	`reference` varchar(100),
	`notes` varchar(2000),
	`subtotal` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`tax_total` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`total` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`journal_entry_id` bigint unsigned,
	`void_entry_id` bigint unsigned,
	`issued_at` datetime(3),
	`voided_at` datetime(3),
	`created_by` bigint unsigned,
	`issued_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `invoices_id` PRIMARY KEY(`id`),
	CONSTRAINT `invoices_company_number_uq` UNIQUE(`company_id`,`invoice_number`),
	CONSTRAINT `invoices_dates_chk` CHECK(`invoices`.`due_date` >= `invoices`.`issue_date`),
	CONSTRAINT `invoices_status_chk` CHECK((`invoices`.`status` = 'draft' AND `invoices`.`invoice_number` IS NULL AND `invoices`.`journal_entry_id` IS NULL)
        OR (`invoices`.`status` = 'issued' AND `invoices`.`invoice_number` IS NOT NULL AND `invoices`.`journal_entry_id` IS NOT NULL AND `invoices`.`void_entry_id` IS NULL)
        OR (`invoices`.`status` = 'void' AND `invoices`.`invoice_number` IS NOT NULL AND `invoices`.`journal_entry_id` IS NOT NULL AND `invoices`.`void_entry_id` IS NOT NULL)),
	CONSTRAINT `invoices_totals_chk` CHECK(`invoices`.`total` = `invoices`.`subtotal` + `invoices`.`tax_total` AND `invoices`.`subtotal` >= 0 AND `invoices`.`tax_total` >= 0)
);
--> statement-breakpoint
ALTER TABLE `companies` ADD `next_invoice_number` int unsigned DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `companies` ADD `receivable_account_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `companies` ADD `sales_tax_account_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `customers` ADD CONSTRAINT `customers_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_invoice_id_invoices_id_fk` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_revenue_account_id_accounts_id_fk` FOREIGN KEY (`revenue_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_customer_id_customers_id_fk` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_journal_entry_id_journal_entries_id_fk` FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_void_entry_id_journal_entries_id_fk` FOREIGN KEY (`void_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_issued_by_users_id_fk` FOREIGN KEY (`issued_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `customers_company_name_idx` ON `customers` (`company_id`,`name`);--> statement-breakpoint
CREATE INDEX `invoices_company_status_idx` ON `invoices` (`company_id`,`status`);--> statement-breakpoint
CREATE INDEX `invoices_customer_idx` ON `invoices` (`customer_id`);--> statement-breakpoint
ALTER TABLE `companies` ADD CONSTRAINT `companies_receivable_account_id_accounts_id_fk` FOREIGN KEY (`receivable_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `companies` ADD CONSTRAINT `companies_sales_tax_account_id_accounts_id_fk` FOREIGN KEY (`sales_tax_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;