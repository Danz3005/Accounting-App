-- Cash accounts (accounts.is_cash) replace the bank accounts of banking as the
-- cash the cash flow statement explains. The CHECK accounts_cash_chk keeps them
-- to postable, non-control asset accounts; these triggers add what a CHECK
-- can't see: Accounts Receivable is never cash.
CREATE TRIGGER `accounts_cash_bi` BEFORE INSERT ON `accounts`
FOR EACH ROW
BEGIN
  IF NEW.is_cash = 1 AND NEW.id <=> (SELECT receivable_account_id FROM companies WHERE id = NEW.company_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the receivable account cannot be a cash account';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `accounts_cash_bu` BEFORE UPDATE ON `accounts`
FOR EACH ROW
BEGIN
  IF NEW.is_cash = 1 AND NEW.id <=> (SELECT receivable_account_id FROM companies WHERE id = NEW.company_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the receivable account cannot be a cash account';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `companies_cash_bu` BEFORE UPDATE ON `companies`
FOR EACH ROW
BEGIN
  IF NOT (NEW.receivable_account_id <=> OLD.receivable_account_id)
     AND EXISTS (SELECT 1 FROM accounts WHERE id = NEW.receivable_account_id AND is_cash = 1) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a cash account cannot be the receivable account';
  END IF;
END;
