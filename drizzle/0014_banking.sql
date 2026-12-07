CREATE TABLE `bank_accounts` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`account_id` bigint unsigned NOT NULL,
	`kind` enum('bank','cash') NOT NULL DEFAULT 'bank',
	`bank_name` varchar(200),
	`number_tail` varchar(4),
	`csv_mapping` json,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bank_accounts_id` PRIMARY KEY(`id`),
	CONSTRAINT `bank_accounts_account_uq` UNIQUE(`account_id`)
);
--> statement-breakpoint
CREATE TABLE `bank_reconciliation_lines` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`reconciliation_id` bigint unsigned NOT NULL,
	`journal_line_id` bigint unsigned NOT NULL,
	CONSTRAINT `bank_reconciliation_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `bank_rec_lines_line_uq` UNIQUE(`journal_line_id`)
);
--> statement-breakpoint
CREATE TABLE `bank_reconciliations` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`bank_account_id` bigint unsigned NOT NULL,
	`statement_date` date NOT NULL,
	`opening_balance` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`closing_balance` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`status` enum('open','completed') NOT NULL DEFAULT 'open',
	`notes` varchar(1000),
	`created_by` bigint unsigned,
	`completed_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`completed_at` datetime(3),
	CONSTRAINT `bank_reconciliations_id` PRIMARY KEY(`id`),
	CONSTRAINT `bank_recs_account_date_uq` UNIQUE(`bank_account_id`,`statement_date`),
	CONSTRAINT `bank_recs_status_chk` CHECK((`bank_reconciliations`.`status` = 'open' AND `bank_reconciliations`.`completed_at` IS NULL) OR (`bank_reconciliations`.`status` = 'completed' AND `bank_reconciliations`.`completed_at` IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE `bank_statement_imports` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`bank_account_id` bigint unsigned NOT NULL,
	`file_name` varchar(255) NOT NULL,
	`rows_imported` int unsigned NOT NULL DEFAULT 0,
	`rows_skipped` int unsigned NOT NULL DEFAULT 0,
	`imported_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bank_statement_imports_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `bank_statement_lines` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`bank_account_id` bigint unsigned NOT NULL,
	`import_id` bigint unsigned NOT NULL,
	`line_date` date NOT NULL,
	`description` varchar(500) NOT NULL,
	`reference` varchar(100),
	`amount` decimal(19,4) NOT NULL,
	`line_hash` char(64) NOT NULL,
	`occurrence` int unsigned NOT NULL DEFAULT 1,
	`journal_line_id` bigint unsigned,
	`ignored` boolean NOT NULL DEFAULT false,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bank_statement_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `bank_lines_dedupe_uq` UNIQUE(`bank_account_id`,`line_hash`,`occurrence`),
	CONSTRAINT `bank_lines_journal_line_uq` UNIQUE(`journal_line_id`),
	CONSTRAINT `bank_lines_amount_chk` CHECK(`bank_statement_lines`.`amount` <> 0),
	CONSTRAINT `bank_lines_ignored_chk` CHECK(NOT (`bank_statement_lines`.`ignored` AND `bank_statement_lines`.`journal_line_id` IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE `accounts` ADD `cash_flow_category` enum('operating','investing','financing');--> statement-breakpoint
ALTER TABLE `bank_accounts` ADD CONSTRAINT `bank_accounts_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_accounts` ADD CONSTRAINT `bank_accounts_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_reconciliation_lines` ADD CONSTRAINT `bank_reconciliation_lines_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_reconciliation_lines` ADD CONSTRAINT `bank_rec_lines_rec_fk` FOREIGN KEY (`reconciliation_id`) REFERENCES `bank_reconciliations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_reconciliation_lines` ADD CONSTRAINT `bank_rec_lines_line_fk` FOREIGN KEY (`journal_line_id`) REFERENCES `journal_lines`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_reconciliations` ADD CONSTRAINT `bank_reconciliations_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_reconciliations` ADD CONSTRAINT `bank_reconciliations_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_reconciliations` ADD CONSTRAINT `bank_reconciliations_completed_by_users_id_fk` FOREIGN KEY (`completed_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_reconciliations` ADD CONSTRAINT `bank_recs_account_fk` FOREIGN KEY (`bank_account_id`) REFERENCES `bank_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_statement_imports` ADD CONSTRAINT `bank_statement_imports_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_statement_imports` ADD CONSTRAINT `bank_statement_imports_imported_by_users_id_fk` FOREIGN KEY (`imported_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_statement_imports` ADD CONSTRAINT `bank_imports_account_fk` FOREIGN KEY (`bank_account_id`) REFERENCES `bank_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_statement_lines` ADD CONSTRAINT `bank_statement_lines_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_statement_lines` ADD CONSTRAINT `bank_lines_account_fk` FOREIGN KEY (`bank_account_id`) REFERENCES `bank_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_statement_lines` ADD CONSTRAINT `bank_lines_import_fk` FOREIGN KEY (`import_id`) REFERENCES `bank_statement_imports`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_statement_lines` ADD CONSTRAINT `bank_lines_journal_line_fk` FOREIGN KEY (`journal_line_id`) REFERENCES `journal_lines`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `bank_accounts_company_idx` ON `bank_accounts` (`company_id`);--> statement-breakpoint
CREATE INDEX `bank_rec_lines_rec_idx` ON `bank_reconciliation_lines` (`reconciliation_id`);--> statement-breakpoint
CREATE INDEX `bank_imports_account_idx` ON `bank_statement_imports` (`bank_account_id`);--> statement-breakpoint
CREATE INDEX `bank_lines_account_date_idx` ON `bank_statement_lines` (`bank_account_id`,`line_date`);--> statement-breakpoint
CREATE INDEX `bank_lines_import_idx` ON `bank_statement_lines` (`import_id`);--> statement-breakpoint
-- Cash flow categories for the existing balance sheet accounts. The same
-- defaults as defaultCashFlowCategory (src/lib/ledger/cash-flow-category.ts).
UPDATE `accounts` SET `cash_flow_category` = CASE
  WHEN `type` = 'equity' THEN 'financing'
  WHEN `type` = 'liability'
       AND (LOWER(`name`) LIKE '%loan%' OR LOWER(`name`) LIKE '%mortgage%' OR LOWER(`name`) LIKE '%borrowing%'
            OR LOWER(`name`) LIKE '%notes payable%') THEN 'financing'
  WHEN `type` = 'asset'
       AND LOWER(`name`) NOT LIKE '%depreciation%' AND LOWER(`name`) NOT LIKE '%amortisation%'
       AND LOWER(`name`) NOT LIKE '%amortization%'
       AND (LOWER(`name`) LIKE '%equipment%' OR LOWER(`name`) LIKE '%vehicle%' OR LOWER(`name`) LIKE '%furniture%'
            OR LOWER(`name`) LIKE '%building%' OR LOWER(`name`) LIKE '%property%' OR LOWER(`name`) LIKE '%machinery%'
            OR LOWER(`name`) LIKE '%fixed asset%' OR LOWER(`name`) LIKE '%computer%' OR LOWER(`name`) LIKE '%investment%'
            OR LOWER(`name`) LIKE '%leasehold%') THEN 'investing'
  ELSE 'operating'
END
WHERE `type` IN ('asset', 'liability', 'equity');--> statement-breakpoint
ALTER TABLE `accounts` ADD CONSTRAINT `accounts_cash_flow_chk` CHECK ((`accounts`.`type` IN ('income', 'expense')) = (`accounts`.`cash_flow_category` IS NULL));--> statement-breakpoint
-- Register the cash and bank accounts already in use: the starter chart's
-- 1010 and 1020, each company's default deposit and payment accounts, and
-- every account money has been received into or paid from.
INSERT INTO `bank_accounts` (`company_id`, `account_id`, `kind`)
SELECT a.company_id, a.id,
       CASE WHEN a.code = '1010' OR LOWER(a.name) LIKE '%cash on hand%' OR LOWER(a.name) LIKE '%petty cash%'
            THEN 'cash' ELSE 'bank' END
  FROM `accounts` a
  JOIN `companies` c ON c.id = a.company_id
 WHERE a.type = 'asset' AND a.is_postable = 1 AND a.is_control = 0
   AND (c.receivable_account_id IS NULL OR a.id <> c.receivable_account_id)
   AND (a.code IN ('1010', '1020')
        OR a.id <=> c.default_deposit_account_id
        OR a.id <=> c.default_payment_account_id
        OR a.id IN (SELECT deposit_account_id FROM customer_payments)
        OR a.id IN (SELECT paid_from_account_id FROM supplier_payments)
        OR a.id IN (SELECT paid_from_account_id FROM customer_refunds));
