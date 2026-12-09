-- Fixed assets and depreciation: database guards duplicating src/lib/assets.
-- A class uses postable, non-control accounts of its company (cost and
-- accumulated depreciation are assets, the charge is an expense), and its rate
-- and accounts are fixed once one of its assets was depreciated. A depreciated
-- asset keeps its cost, class and dates, is never charged below zero and can't
-- be disposed in a month already charged. A depreciation run is born posted on
-- a month end, dated after the last one, with its posted journal entry; it is
-- immutable, only the latest can be voided and nothing is ever deleted.

CREATE TRIGGER `asset_classes_bi` BEFORE INSERT ON `asset_classes`
FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id = NEW.asset_account_id AND a.company_id = NEW.company_id
                  AND a.type = 'asset' AND a.is_postable AND NOT a.is_control)
     OR NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id = NEW.accumulated_account_id AND a.company_id = NEW.company_id
                  AND a.type = 'asset' AND a.is_postable AND NOT a.is_control)
     OR NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id = NEW.expense_account_id AND a.company_id = NEW.company_id
                  AND a.type = 'expense' AND a.is_postable AND NOT a.is_control) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an asset class uses postable asset and expense accounts of its company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `asset_classes_bu` BEFORE UPDATE ON `asset_classes`
FOR EACH ROW
BEGIN
  IF NEW.company_id <> OLD.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an asset class stays in its company';
  END IF;
  IF NEW.rate <> OLD.rate OR NEW.asset_account_id <> OLD.asset_account_id
     OR NEW.accumulated_account_id <> OLD.accumulated_account_id OR NEW.expense_account_id <> OLD.expense_account_id THEN
    IF EXISTS (SELECT 1 FROM depreciation_run_lines l
                JOIN depreciation_runs r ON r.id = l.run_id
                JOIN fixed_assets f ON f.id = l.asset_id
               WHERE f.class_id = OLD.id AND r.status = 'posted') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the rate and accounts of a depreciated asset class are fixed';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id = NEW.asset_account_id AND a.company_id = NEW.company_id
                    AND a.type = 'asset' AND a.is_postable AND NOT a.is_control)
       OR NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id = NEW.accumulated_account_id AND a.company_id = NEW.company_id
                    AND a.type = 'asset' AND a.is_postable AND NOT a.is_control)
       OR NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id = NEW.expense_account_id AND a.company_id = NEW.company_id
                    AND a.type = 'expense' AND a.is_postable AND NOT a.is_control) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an asset class uses postable asset and expense accounts of its company';
    END IF;
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `fixed_assets_bi` BEFORE INSERT ON `fixed_assets`
FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM asset_classes c WHERE c.id = NEW.class_id AND c.company_id = NEW.company_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an asset belongs to a class of its company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `fixed_assets_bu` BEFORE UPDATE ON `fixed_assets`
FOR EACH ROW
BEGIN
  IF NEW.company_id <> OLD.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an asset stays in its company';
  END IF;
  IF NEW.class_id <> OLD.class_id
     AND NOT EXISTS (SELECT 1 FROM asset_classes c WHERE c.id = NEW.class_id AND c.company_id = NEW.company_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an asset belongs to a class of its company';
  END IF;
  IF (NEW.class_id <> OLD.class_id OR NEW.cost <> OLD.cost OR NEW.acquired_date <> OLD.acquired_date
      OR NEW.depreciation_start_date <> OLD.depreciation_start_date OR NEW.opening_accumulated <> OLD.opening_accumulated)
     AND EXISTS (SELECT 1 FROM depreciation_run_lines l JOIN depreciation_runs r ON r.id = l.run_id
                  WHERE l.asset_id = OLD.id AND r.status = 'posted') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a depreciated asset keeps its cost, class and dates';
  END IF;
  IF NEW.disposed_date IS NOT NULL AND NOT (NEW.disposed_date <=> OLD.disposed_date)
     AND EXISTS (SELECT 1 FROM depreciation_run_lines l JOIN depreciation_runs r ON r.id = l.run_id
                  WHERE l.asset_id = OLD.id AND r.status = 'posted'
                    AND r.run_date >= DATE_FORMAT(NEW.disposed_date, '%Y-%m-01')) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an asset cannot be disposed in a month already depreciated';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `depreciation_runs_bi` BEFORE INSERT ON `depreciation_runs`
FOR EACH ROW
BEGIN
  IF NEW.status <> 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a depreciation run starts posted';
  END IF;
  IF NEW.run_date <> LAST_DAY(NEW.run_date) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a depreciation run is dated the last day of a month';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.id = NEW.journal_entry_id AND e.company_id = NEW.company_id
                  AND e.status = 'posted' AND e.entry_date = NEW.run_date) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a depreciation run needs its posted journal entry';
  END IF;
  IF EXISTS (SELECT 1 FROM depreciation_runs r WHERE r.company_id = NEW.company_id AND r.status = 'posted'
              AND r.run_date >= NEW.run_date) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a depreciation run is dated after the last one';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `depreciation_runs_bu` BEFORE UPDATE ON `depreciation_runs`
FOR EACH ROW
BEGIN
  IF OLD.status = 'void' OR NEW.status <> 'void'
     OR NEW.company_id <> OLD.company_id OR NEW.run_number <> OLD.run_number OR NEW.run_date <> OLD.run_date
     OR NEW.journal_entry_id <> OLD.journal_entry_id OR NOT (NEW.notes <=> OLD.notes)
     OR NOT (NEW.created_by <=> OLD.created_by) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a depreciation run is immutable; void it to correct it';
  END IF;
  IF EXISTS (SELECT 1 FROM depreciation_runs r WHERE r.company_id = OLD.company_id AND r.status = 'posted'
              AND r.id <> OLD.id AND r.run_date > OLD.run_date) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only the latest depreciation run can be voided';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.id = NEW.void_entry_id AND e.company_id = NEW.company_id
                  AND e.status = 'posted' AND e.reversal_of_id = OLD.journal_entry_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: voiding a depreciation run needs the reversal of its entry';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `depreciation_runs_bd` BEFORE DELETE ON `depreciation_runs`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: depreciation runs are never deleted';
END;
--> statement-breakpoint

CREATE TRIGGER `depreciation_run_lines_bi` BEFORE INSERT ON `depreciation_run_lines`
FOR EACH ROW
BEGIN
  DECLARE v_cost DECIMAL(25,4);
  DECLARE v_opening DECIMAL(25,4);
  DECLARE v_charged DECIMAL(25,4) DEFAULT 0;
  IF NOT EXISTS (SELECT 1 FROM depreciation_runs r WHERE r.id = NEW.run_id AND r.company_id = NEW.company_id
                  AND r.status = 'posted') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a depreciation line belongs to a posted run of its company';
  END IF;
  SELECT f.cost, f.opening_accumulated INTO v_cost, v_opening
    FROM fixed_assets f WHERE f.id = NEW.asset_id AND f.company_id = NEW.company_id;
  IF v_cost IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a depreciation line names an asset of its company';
  END IF;
  SELECT COALESCE(SUM(l.amount), 0) INTO v_charged
    FROM depreciation_run_lines l JOIN depreciation_runs r ON r.id = l.run_id
   WHERE l.asset_id = NEW.asset_id AND r.status = 'posted';
  IF v_opening + v_charged + NEW.amount > v_cost THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an asset is never depreciated below zero';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `depreciation_run_lines_bu` BEFORE UPDATE ON `depreciation_run_lines`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: depreciation lines are immutable';
END;
--> statement-breakpoint

CREATE TRIGGER `depreciation_run_lines_bd` BEFORE DELETE ON `depreciation_run_lines`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: depreciation lines are immutable';
END;
