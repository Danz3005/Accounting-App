-- Fiscal periods: the database side of the rules the app checks without a
-- journal entry. Posting is guarded by `journal_entries_bu` (0001); these
-- cover the rows that are dated but post nothing on their own:
--   * allocations (applied credit) must be dated in an open period, so a
--     closed month's aged receivables / payables cannot change;
--   * stock moves (transfers post nothing) must be dated in an open period;
--   * fiscal periods are never deleted.
-- New triggers only; nothing is recreated. They run after the existing
-- BEFORE INSERT triggers of each table (no FOLLOWS needed).

CREATE TRIGGER `fiscal_periods_bd` BEFORE DELETE ON `fiscal_periods`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: fiscal periods cannot be deleted';
END;
--> statement-breakpoint

CREATE TRIGGER `payment_allocations_period_bi` BEFORE INSERT ON `payment_allocations`
FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM fiscal_periods p JOIN invoices i ON i.company_id = p.company_id
                  WHERE i.id = NEW.invoice_id AND p.status = 'open'
                    AND NEW.applied_date BETWEEN p.start_date AND p.end_date) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the applied date is not in an open fiscal period';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `credit_note_allocations_period_bi` BEFORE INSERT ON `credit_note_allocations`
FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM fiscal_periods p JOIN invoices i ON i.company_id = p.company_id
                  WHERE i.id = NEW.invoice_id AND p.status = 'open'
                    AND NEW.applied_date BETWEEN p.start_date AND p.end_date) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the applied date is not in an open fiscal period';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_payment_allocations_period_bi` BEFORE INSERT ON `supplier_payment_allocations`
FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM fiscal_periods p JOIN bills b ON b.company_id = p.company_id
                  WHERE b.id = NEW.bill_id AND p.status = 'open'
                    AND NEW.applied_date BETWEEN p.start_date AND p.end_date) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the applied date is not in an open fiscal period';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_credit_allocations_period_bi` BEFORE INSERT ON `supplier_credit_allocations`
FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM fiscal_periods p JOIN bills b ON b.company_id = p.company_id
                  WHERE b.id = NEW.bill_id AND p.status = 'open'
                    AND NEW.applied_date BETWEEN p.start_date AND p.end_date) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the applied date is not in an open fiscal period';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `stock_moves_period_bi` BEFORE INSERT ON `stock_moves`
FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM fiscal_periods p
                  WHERE p.company_id = NEW.company_id AND p.status = 'open'
                    AND NEW.move_date BETWEEN p.start_date AND p.end_date) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the stock move date is not in an open fiscal period';
  END IF;
END;
