-- Banking: database guards duplicating src/lib/banking.
--
-- Nothing here touches the ledger. A reconciliation clears posted journal
-- lines of one bank account's ledger account by pointing at them; a line
-- clears at most once (unique key) and a completed reconciliation is locked.
-- Statement rows are the bank's side: fixed once imported, matched to at most
-- one ledger line of the same amount and direction.

-- ---------------------------------------------------------------------------
-- Bank accounts
-- ---------------------------------------------------------------------------
CREATE TRIGGER `bank_accounts_bi` BEFORE INSERT ON `bank_accounts`
FOR EACH ROW
BEGIN
  DECLARE v_company BIGINT UNSIGNED;
  DECLARE v_type VARCHAR(10);
  DECLARE v_postable TINYINT;
  DECLARE v_control TINYINT;

  SELECT company_id, type, is_postable, is_control INTO v_company, v_type, v_postable, v_control
    FROM accounts WHERE id = NEW.account_id;
  IF v_company IS NULL OR v_company <> NEW.company_id OR v_type <> 'asset' OR v_postable = 0 OR v_control = 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a bank account needs a postable asset account of the same company that is not a control account';
  END IF;
  IF NEW.account_id <=> (SELECT receivable_account_id FROM companies WHERE id = NEW.company_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the receivable account cannot be a bank account';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `bank_accounts_bu` BEFORE UPDATE ON `bank_accounts`
FOR EACH ROW
BEGIN
  IF NEW.company_id <> OLD.company_id OR NEW.account_id <> OLD.account_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a bank account cannot move to another company or ledger account';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Reconciliations
-- ---------------------------------------------------------------------------
CREATE TRIGGER `bank_reconciliations_bi` BEFORE INSERT ON `bank_reconciliations`
FOR EACH ROW
BEGIN
  DECLARE v_company BIGINT UNSIGNED;
  DECLARE v_last_date DATE;
  DECLARE v_last_closing DECIMAL(19,4);

  -- Locks the bank account, so two reconciliations cannot start at once.
  SELECT company_id INTO v_company FROM bank_accounts WHERE id = NEW.bank_account_id FOR UPDATE;
  IF v_company IS NULL OR v_company <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the bank account belongs to another company';
  END IF;
  IF NEW.status <> 'open' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a reconciliation starts open and is completed afterwards';
  END IF;
  IF EXISTS (SELECT 1 FROM bank_reconciliations WHERE bank_account_id = NEW.bank_account_id AND status = 'open') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: this bank account already has a reconciliation in progress';
  END IF;

  SELECT statement_date, closing_balance INTO v_last_date, v_last_closing
    FROM bank_reconciliations
   WHERE bank_account_id = NEW.bank_account_id
   ORDER BY statement_date DESC LIMIT 1;
  IF v_last_date IS NOT NULL AND NEW.statement_date <= v_last_date THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the statement date must be after the last reconciliation';
  END IF;
  IF NEW.opening_balance <> COALESCE(v_last_closing, 0) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the opening balance must be the closing balance of the last reconciliation';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `bank_reconciliations_bu` BEFORE UPDATE ON `bank_reconciliations`
FOR EACH ROW
BEGIN
  DECLARE v_cleared DECIMAL(25,4) DEFAULT 0;

  IF NEW.company_id <> OLD.company_id OR NEW.bank_account_id <> OLD.bank_account_id
     OR NEW.statement_date <> OLD.statement_date OR NEW.opening_balance <> OLD.opening_balance THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a reconciliation''s bank account, statement date and opening balance cannot change';
  END IF;

  IF OLD.status = 'completed' THEN
    IF NEW.status = 'completed' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: completed reconciliations are locked';
    END IF;
    -- Reopening: the latest one only, with nothing else changed.
    IF NEW.closing_balance <> OLD.closing_balance THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: completed reconciliations are locked';
    END IF;
    IF EXISTS (SELECT 1 FROM bank_reconciliations
                WHERE bank_account_id = OLD.bank_account_id AND statement_date > OLD.statement_date) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only the latest reconciliation of a bank account can be reopened';
    END IF;
  ELSEIF NEW.status = 'completed' THEN
    SELECT COALESCE(SUM(l.debit - l.credit), 0) INTO v_cleared
      FROM bank_reconciliation_lines r
      JOIN journal_lines l ON l.id = r.journal_line_id
     WHERE r.reconciliation_id = OLD.id;
    IF NEW.opening_balance + v_cleared <> NEW.closing_balance THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the cleared balance does not equal the statement closing balance';
    END IF;
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `bank_reconciliations_bd` BEFORE DELETE ON `bank_reconciliations`
FOR EACH ROW
BEGIN
  IF OLD.status <> 'open' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: completed reconciliations cannot be deleted';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Cleared lines
-- ---------------------------------------------------------------------------
CREATE TRIGGER `bank_reconciliation_lines_bi` BEFORE INSERT ON `bank_reconciliation_lines`
FOR EACH ROW
BEGIN
  DECLARE v_company BIGINT UNSIGNED;
  DECLARE v_status VARCHAR(10);
  DECLARE v_date DATE;
  DECLARE v_bank_account BIGINT UNSIGNED;
  DECLARE v_ledger_account BIGINT UNSIGNED;
  DECLARE v_line_account BIGINT UNSIGNED;
  DECLARE v_entry_company BIGINT UNSIGNED;
  DECLARE v_entry_status VARCHAR(10);
  DECLARE v_entry_date DATE;

  -- Locks the reconciliation, so it cannot be completed while a line is added.
  SELECT company_id, status, statement_date, bank_account_id INTO v_company, v_status, v_date, v_bank_account
    FROM bank_reconciliations WHERE id = NEW.reconciliation_id FOR UPDATE;
  SELECT account_id INTO v_ledger_account FROM bank_accounts WHERE id = v_bank_account;
  SELECT l.account_id, e.company_id, e.status, e.entry_date
    INTO v_line_account, v_entry_company, v_entry_status, v_entry_date
    FROM journal_lines l
    JOIN journal_entries e ON e.id = l.entry_id
   WHERE l.id = NEW.journal_line_id;

  IF v_company IS NULL OR v_company <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the reconciliation belongs to another company';
  END IF;
  IF v_status <> 'open' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: completed reconciliations are locked';
  END IF;
  IF v_entry_company IS NULL OR v_entry_company <> NEW.company_id OR v_entry_status <> 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only posted lines of the same company can be cleared';
  END IF;
  IF v_line_account <> v_ledger_account THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the line is not on this bank account';
  END IF;
  IF v_entry_date > v_date THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a line dated after the statement date cannot be cleared';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `bank_reconciliation_lines_bu` BEFORE UPDATE ON `bank_reconciliation_lines`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: cleared lines cannot be changed; untick and tick again';
END;
--> statement-breakpoint

CREATE TRIGGER `bank_reconciliation_lines_bd` BEFORE DELETE ON `bank_reconciliation_lines`
FOR EACH ROW
BEGIN
  IF (SELECT status FROM bank_reconciliations WHERE id = OLD.reconciliation_id FOR UPDATE) <> 'open' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: completed reconciliations are locked';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Statement imports and rows
-- ---------------------------------------------------------------------------
CREATE TRIGGER `bank_statement_imports_bi` BEFORE INSERT ON `bank_statement_imports`
FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM bank_accounts WHERE id = NEW.bank_account_id AND company_id = NEW.company_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the bank account belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `bank_statement_imports_bu` BEFORE UPDATE ON `bank_statement_imports`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: statement imports cannot be changed';
END;
--> statement-breakpoint

CREATE TRIGGER `bank_statement_lines_bi` BEFORE INSERT ON `bank_statement_lines`
FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM bank_statement_imports
                  WHERE id = NEW.import_id AND company_id = NEW.company_id AND bank_account_id = NEW.bank_account_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the statement row does not belong to this import';
  END IF;
  IF NEW.journal_line_id IS NOT NULL OR NEW.ignored THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: statement rows are imported unmatched';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `bank_statement_lines_bu` BEFORE UPDATE ON `bank_statement_lines`
FOR EACH ROW
BEGIN
  DECLARE v_ledger_account BIGINT UNSIGNED;
  DECLARE v_line_account BIGINT UNSIGNED;
  DECLARE v_debit DECIMAL(19,4);
  DECLARE v_credit DECIMAL(19,4);
  DECLARE v_entry_company BIGINT UNSIGNED;
  DECLARE v_entry_status VARCHAR(10);

  IF NEW.company_id <> OLD.company_id OR NEW.bank_account_id <> OLD.bank_account_id OR NEW.import_id <> OLD.import_id
     OR NEW.line_date <> OLD.line_date OR NEW.description <> OLD.description
     OR NOT (NEW.reference <=> OLD.reference) OR NEW.amount <> OLD.amount
     OR NEW.line_hash <> OLD.line_hash OR NEW.occurrence <> OLD.occurrence THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: imported statement rows cannot be changed';
  END IF;

  IF NOT (NEW.journal_line_id <=> OLD.journal_line_id) THEN
    IF OLD.journal_line_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM bank_reconciliation_lines r
                     JOIN bank_reconciliations b ON b.id = r.reconciliation_id
                    WHERE r.journal_line_id = OLD.journal_line_id AND b.status = 'completed') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: this match is part of a completed reconciliation';
    END IF;
    IF NEW.journal_line_id IS NOT NULL THEN
      SELECT account_id INTO v_ledger_account FROM bank_accounts WHERE id = NEW.bank_account_id;
      SELECT l.account_id, l.debit, l.credit, e.company_id, e.status
        INTO v_line_account, v_debit, v_credit, v_entry_company, v_entry_status
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id
       WHERE l.id = NEW.journal_line_id;
      IF v_entry_company IS NULL OR v_entry_company <> NEW.company_id OR v_entry_status <> 'posted'
         OR v_line_account <> v_ledger_account THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a statement row matches a posted line on its own bank account';
      END IF;
      IF v_debit - v_credit <> NEW.amount THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the matched line must have the same amount and direction as the statement row';
      END IF;
    END IF;
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `bank_statement_lines_bd` BEFORE DELETE ON `bank_statement_lines`
FOR EACH ROW
BEGIN
  IF OLD.journal_line_id IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a matched statement row cannot be deleted; unmatch it first';
  END IF;
END;
