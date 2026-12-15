-- Banking is removed. Before its tables go, what the rest of the books took
-- from them is copied across:
-- - the accounts registered as bank accounts become cash accounts
--   (accounts.is_cash), which the cash flow statement reads now;
-- - a revaluation line of a foreign bank account names that ledger account
--   (fx_revaluation_lines.account_id) instead of the bank account. The lines
--   are immutable, so their update trigger is set aside for the copy and put
--   back as it was (0017).
UPDATE `accounts` a JOIN `bank_accounts` b ON b.`account_id` = a.`id` SET a.`is_cash` = 1;--> statement-breakpoint
DROP TRIGGER IF EXISTS `fx_revaluation_lines_bu`;--> statement-breakpoint
UPDATE `fx_revaluation_lines` l JOIN `bank_accounts` b ON b.`id` = l.`bank_account_id` SET l.`account_id` = b.`account_id`;--> statement-breakpoint
CREATE TRIGGER `fx_revaluation_lines_bu` BEFORE UPDATE ON `fx_revaluation_lines`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: revaluation lines are immutable';
END;
--> statement-breakpoint
ALTER TABLE `fx_revaluation_lines` DROP FOREIGN KEY `fx_reval_lines_bank_fk`;--> statement-breakpoint
ALTER TABLE `fx_revaluation_lines` DROP COLUMN `bank_account_id`;--> statement-breakpoint
-- Children first: the banking foreign keys are restrict. Their triggers go with the tables.
DROP TABLE `bank_reconciliation_lines`;--> statement-breakpoint
DROP TABLE `bank_statement_lines`;--> statement-breakpoint
DROP TABLE `bank_reconciliations`;--> statement-breakpoint
DROP TABLE `bank_statement_imports`;--> statement-breakpoint
DROP TABLE `bank_accounts`;
