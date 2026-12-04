-- Double-entry integrity enforced by the database itself.
-- The application validates the same rules first and reports friendly errors;
-- these triggers are the last line of defence against bugs and direct SQL.
-- Every message starts with "LEDGER:" so the app can recognise it.

-- Entries are always born as drafts, so posting always passes the checks below.
CREATE TRIGGER `journal_entries_bi` BEFORE INSERT ON `journal_entries`
FOR EACH ROW
BEGIN
  IF NEW.status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: journal entries must be created as drafts, then posted';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `journal_entries_bu` BEFORE UPDATE ON `journal_entries`
FOR EACH ROW
BEGIN
  DECLARE v_lines INT DEFAULT 0;
  DECLARE v_debit DECIMAL(25,4) DEFAULT 0;
  DECLARE v_credit DECIMAL(25,4) DEFAULT 0;
  DECLARE v_bad_accounts INT DEFAULT 0;
  DECLARE v_open_periods INT DEFAULT 0;

  IF OLD.status = 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posted journal entries are immutable; post a reversing entry instead';
  END IF;

  IF NEW.company_id <> OLD.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a journal entry cannot move to another company';
  END IF;

  IF NEW.status = 'posted' THEN
    SELECT COUNT(*), COALESCE(SUM(l.debit), 0), COALESCE(SUM(l.credit), 0),
           COALESCE(SUM(a.company_id <> NEW.company_id OR a.is_postable = 0 OR a.is_active = 0), 0)
      INTO v_lines, v_debit, v_credit, v_bad_accounts
      FROM journal_lines l
      JOIN accounts a ON a.id = l.account_id
     WHERE l.entry_id = NEW.id;

    IF v_lines < 2 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a journal entry needs at least two lines';
    END IF;
    IF v_debit <> v_credit THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: total debits must equal total credits';
    END IF;
    IF v_debit <= 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a journal entry cannot total zero';
    END IF;
    IF v_bad_accounts > 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: lines must use active, postable accounts of the same company';
    END IF;

    SELECT COUNT(*) INTO v_open_periods
      FROM fiscal_periods p
     WHERE p.company_id = NEW.company_id
       AND p.status = 'open'
       AND NEW.entry_date BETWEEN p.start_date AND p.end_date;
    IF v_open_periods = 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the entry date is not in an open fiscal period';
    END IF;
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `journal_entries_bd` BEFORE DELETE ON `journal_entries`
FOR EACH ROW
BEGIN
  IF OLD.status = 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posted journal entries cannot be deleted';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `journal_lines_bi` BEFORE INSERT ON `journal_lines`
FOR EACH ROW
BEGIN
  IF (SELECT status FROM journal_entries WHERE id = NEW.entry_id) = 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: cannot add lines to a posted journal entry';
  END IF;
  IF (SELECT company_id FROM accounts WHERE id = NEW.account_id)
     <> (SELECT company_id FROM journal_entries WHERE id = NEW.entry_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: line account belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `journal_lines_bu` BEFORE UPDATE ON `journal_lines`
FOR EACH ROW
BEGIN
  IF (SELECT status FROM journal_entries WHERE id = OLD.entry_id) = 'posted'
     OR (SELECT status FROM journal_entries WHERE id = NEW.entry_id) = 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: lines of a posted journal entry are immutable';
  END IF;
  IF (SELECT company_id FROM accounts WHERE id = NEW.account_id)
     <> (SELECT company_id FROM journal_entries WHERE id = NEW.entry_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: line account belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `journal_lines_bd` BEFORE DELETE ON `journal_lines`
FOR EACH ROW
BEGIN
  IF (SELECT status FROM journal_entries WHERE id = OLD.entry_id) = 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: lines of a posted journal entry cannot be deleted';
  END IF;
END;
--> statement-breakpoint

-- Fiscal periods of one company never overlap, so a date maps to one period.
CREATE TRIGGER `fiscal_periods_bi` BEFORE INSERT ON `fiscal_periods`
FOR EACH ROW
BEGIN
  IF EXISTS (SELECT 1 FROM fiscal_periods p
              WHERE p.company_id = NEW.company_id
                AND p.start_date <= NEW.end_date
                AND p.end_date >= NEW.start_date) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: fiscal periods cannot overlap';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `fiscal_periods_bu` BEFORE UPDATE ON `fiscal_periods`
FOR EACH ROW
BEGIN
  IF NEW.start_date <> OLD.start_date OR NEW.end_date <> OLD.end_date OR NEW.company_id <> OLD.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: fiscal period dates cannot be changed';
  END IF;
END;
