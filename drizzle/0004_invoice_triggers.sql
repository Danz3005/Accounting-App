-- Invoice settings for companies that existed before invoicing: use the
-- starter chart's Accounts Receivable (1100) and Taxes Payable (2100).
UPDATE `companies` c
   SET c.receivable_account_id = (SELECT a.id FROM accounts a
                                   WHERE a.company_id = c.id AND a.code = '1100' AND a.is_postable = 1 LIMIT 1),
       c.sales_tax_account_id = (SELECT a.id FROM accounts a
                                  WHERE a.company_id = c.id AND a.code = '2100' AND a.is_postable = 1 LIMIT 1)
 WHERE c.receivable_account_id IS NULL;
--> statement-breakpoint

-- Invoices are born as drafts, so issuing always passes the checks below.
CREATE TRIGGER `invoices_bi` BEFORE INSERT ON `invoices`
FOR EACH ROW
BEGIN
  IF NEW.status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: invoices must be created as drafts, then issued';
  END IF;
  IF (SELECT company_id FROM customers WHERE id = NEW.customer_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: invoice customer belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `invoices_bu` BEFORE UPDATE ON `invoices`
FOR EACH ROW
BEGIN
  DECLARE v_lines INT DEFAULT 0;
  DECLARE v_amount DECIMAL(25,4) DEFAULT 0;
  DECLARE v_tax DECIMAL(25,4) DEFAULT 0;
  DECLARE v_entry_ok INT DEFAULT 0;

  IF NEW.company_id <> OLD.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an invoice cannot move to another company';
  END IF;

  IF OLD.status = 'void' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: void invoices are immutable';
  END IF;

  -- An issued invoice may only become void; nothing else about it can change.
  IF OLD.status = 'issued' THEN
    IF NEW.status <> 'void'
       OR NOT (NEW.customer_id <=> OLD.customer_id AND NEW.invoice_number <=> OLD.invoice_number
               AND NEW.issue_date <=> OLD.issue_date AND NEW.due_date <=> OLD.due_date
               AND NEW.reference <=> OLD.reference AND NEW.notes <=> OLD.notes
               AND NEW.subtotal <=> OLD.subtotal AND NEW.tax_total <=> OLD.tax_total AND NEW.total <=> OLD.total
               AND NEW.journal_entry_id <=> OLD.journal_entry_id AND NEW.issued_at <=> OLD.issued_at
               AND NEW.issued_by <=> OLD.issued_by AND NEW.created_by <=> OLD.created_by) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: issued invoices are immutable; void the invoice instead';
    END IF;
  END IF;

  IF OLD.status = 'draft' AND NEW.status <> 'draft' THEN
    IF NEW.status <> 'issued' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only issued invoices can be voided';
    END IF;
    SELECT COUNT(*), COALESCE(SUM(amount), 0), COALESCE(SUM(tax_amount), 0)
      INTO v_lines, v_amount, v_tax
      FROM invoice_lines WHERE invoice_id = NEW.id;
    IF v_lines = 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an invoice needs at least one line';
    END IF;
    IF v_amount <> NEW.subtotal OR v_tax <> NEW.tax_total THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: invoice totals do not match its lines';
    END IF;
    IF NEW.total <= 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an invoice total must be greater than zero';
    END IF;
    SELECT COUNT(*) INTO v_entry_ok FROM journal_entries
     WHERE id = NEW.journal_entry_id AND company_id = NEW.company_id AND status = 'posted';
    IF v_entry_ok = 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an issued invoice needs its posted journal entry';
    END IF;
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `invoices_bd` BEFORE DELETE ON `invoices`
FOR EACH ROW
BEGIN
  IF OLD.status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: issued invoices cannot be deleted; void the invoice instead';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `invoice_lines_bi` BEFORE INSERT ON `invoice_lines`
FOR EACH ROW
BEGIN
  IF (SELECT status FROM invoices WHERE id = NEW.invoice_id) <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: cannot add lines to an issued invoice';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `invoice_lines_bu` BEFORE UPDATE ON `invoice_lines`
FOR EACH ROW
BEGIN
  IF (SELECT status FROM invoices WHERE id = OLD.invoice_id) <> 'draft'
     OR (SELECT status FROM invoices WHERE id = NEW.invoice_id) <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: lines of an issued invoice are immutable';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `invoice_lines_bd` BEFORE DELETE ON `invoice_lines`
FOR EACH ROW
BEGIN
  IF (SELECT status FROM invoices WHERE id = OLD.invoice_id) <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: lines of an issued invoice cannot be deleted';
  END IF;
END;
