-- Credit notes, customer credit and refunds: database guards duplicating
-- src/lib/invoicing/credit-notes.ts and src/lib/invoicing/credits.ts.
--
-- What an invoice has been paid ("settled") is the sum of allocations from
-- posted payments and issued credit notes, and can never exceed its total.
-- A payment's or credit note's allocations plus its posted refunds can never
-- exceed its amount; what is left is customer credit (still in receivables).

-- ---------------------------------------------------------------------------
-- Payment allocations: now dated, and they share the invoice with credit notes.
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS `payment_allocations_bi`;
--> statement-breakpoint

CREATE TRIGGER `payment_allocations_bi` BEFORE INSERT ON `payment_allocations`
FOR EACH ROW
BEGIN
  DECLARE v_pay_company BIGINT UNSIGNED;
  DECLARE v_pay_customer BIGINT UNSIGNED;
  DECLARE v_pay_status VARCHAR(10);
  DECLARE v_pay_date DATE;
  DECLARE v_pay_amount DECIMAL(19,4);
  DECLARE v_inv_company BIGINT UNSIGNED;
  DECLARE v_inv_customer BIGINT UNSIGNED;
  DECLARE v_inv_status VARCHAR(10);
  DECLARE v_inv_issue DATE;
  DECLARE v_inv_total DECIMAL(19,4);

  SELECT company_id, customer_id, status, payment_date, amount
    INTO v_pay_company, v_pay_customer, v_pay_status, v_pay_date, v_pay_amount
    FROM customer_payments WHERE id = NEW.payment_id FOR UPDATE;
  SELECT company_id, customer_id, status, issue_date, total
    INTO v_inv_company, v_inv_customer, v_inv_status, v_inv_issue, v_inv_total
    FROM invoices WHERE id = NEW.invoice_id FOR UPDATE;

  IF v_pay_status <> 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a void payment cannot be applied';
  END IF;
  IF v_inv_company <> v_pay_company OR v_inv_customer <> v_pay_customer THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a payment can only be applied to invoices of the same company and customer';
  END IF;
  IF v_inv_status <> 'issued' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payments can only be applied to issued invoices';
  END IF;
  IF NEW.applied_date < v_pay_date OR NEW.applied_date < v_inv_issue THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit cannot be applied before the payment or the invoice date';
  END IF;
  IF (SELECT COALESCE(SUM(a.amount), 0) FROM payment_allocations a
        JOIN customer_payments p ON p.id = a.payment_id
       WHERE a.invoice_id = NEW.invoice_id AND p.status = 'posted')
     + (SELECT COALESCE(SUM(a.amount), 0) FROM credit_note_allocations a
          JOIN credit_notes c ON c.id = a.credit_note_id
         WHERE a.invoice_id = NEW.invoice_id AND c.status = 'issued')
     + NEW.amount > v_inv_total THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payments cannot exceed the invoice total';
  END IF;
  IF (SELECT COALESCE(SUM(amount), 0) FROM payment_allocations WHERE payment_id = NEW.payment_id)
     + (SELECT COALESCE(SUM(amount), 0) FROM customer_refunds WHERE payment_id = NEW.payment_id AND status = 'posted')
     + NEW.amount > v_pay_amount THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocations cannot exceed the payment amount';
  END IF;
END;
--> statement-breakpoint

-- Dropped by 0012 for the applied_date backfill.
CREATE TRIGGER `payment_allocations_bu` BEFORE UPDATE ON `payment_allocations`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payment allocations are immutable';
END;
--> statement-breakpoint

-- A payment with posted refunds cannot be voided (a second BEFORE UPDATE trigger, run first).
CREATE TRIGGER `customer_payments_refunds_bu` BEFORE UPDATE ON `customer_payments`
FOR EACH ROW
PRECEDES `customer_payments_bu`
BEGIN
  IF OLD.status = 'posted' AND NEW.status = 'void'
     AND EXISTS (SELECT 1 FROM customer_refunds WHERE payment_id = OLD.id AND status = 'posted') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a payment with refunds cannot be voided; void its refunds first';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Invoices: no void while anything settles it or a credit note corrects it.
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS `invoices_payments_bu`;
--> statement-breakpoint

CREATE TRIGGER `invoices_payments_bu` BEFORE UPDATE ON `invoices`
FOR EACH ROW
BEGIN
  IF OLD.status = 'issued' AND NEW.status = 'void' THEN
    IF EXISTS (SELECT 1 FROM payment_allocations a
                 JOIN customer_payments p ON p.id = a.payment_id
                WHERE a.invoice_id = OLD.id AND p.status = 'posted') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an invoice with payments cannot be voided; void its payments first';
    END IF;
    IF EXISTS (SELECT 1 FROM credit_notes WHERE invoice_id = OLD.id AND status = 'issued') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an invoice with credit notes cannot be voided; void its credit notes first';
    END IF;
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Credit notes: born as drafts; issued once; void once; never deleted once issued.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `credit_notes_bi` BEFORE INSERT ON `credit_notes`
FOR EACH ROW
BEGIN
  IF NEW.status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit notes must be created as drafts, then issued';
  END IF;
  IF (SELECT company_id FROM customers WHERE id = NEW.customer_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit note customer belongs to another company';
  END IF;
  IF NEW.invoice_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM invoices WHERE id = NEW.invoice_id AND company_id = NEW.company_id AND customer_id = NEW.customer_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a credit note can only correct an invoice of the same customer';
  END IF;
  IF NEW.location_id IS NOT NULL AND (SELECT company_id FROM locations WHERE id = NEW.location_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit note location belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `credit_notes_bu` BEFORE UPDATE ON `credit_notes`
FOR EACH ROW
BEGIN
  DECLARE v_lines INT DEFAULT 0;
  DECLARE v_amount DECIMAL(25,4) DEFAULT 0;
  DECLARE v_tax DECIMAL(25,4) DEFAULT 0;
  DECLARE v_inv_total DECIMAL(19,4);
  DECLARE v_inv_status VARCHAR(10);

  IF NEW.company_id <> OLD.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a credit note cannot move to another company';
  END IF;
  IF OLD.status = 'void' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: void credit notes are immutable';
  END IF;

  IF OLD.status = 'draft' THEN
    IF (SELECT company_id FROM customers WHERE id = NEW.customer_id) <> NEW.company_id THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit note customer belongs to another company';
    END IF;
    IF NEW.invoice_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM invoices WHERE id = NEW.invoice_id AND company_id = NEW.company_id AND customer_id = NEW.customer_id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a credit note can only correct an invoice of the same customer';
    END IF;
    IF NEW.location_id IS NOT NULL AND (SELECT company_id FROM locations WHERE id = NEW.location_id) <> NEW.company_id THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit note location belongs to another company';
    END IF;
  END IF;

  -- An issued credit note may only become void; nothing else about it can change.
  IF OLD.status = 'issued' THEN
    IF NEW.status <> 'void'
       OR NOT (NEW.customer_id <=> OLD.customer_id AND NEW.invoice_id <=> OLD.invoice_id
               AND NEW.credit_note_number <=> OLD.credit_note_number AND NEW.issue_date <=> OLD.issue_date
               AND NEW.reference <=> OLD.reference AND NEW.notes <=> OLD.notes AND NEW.location_id <=> OLD.location_id
               AND NEW.subtotal <=> OLD.subtotal AND NEW.tax_total <=> OLD.tax_total AND NEW.total <=> OLD.total
               AND NEW.journal_entry_id <=> OLD.journal_entry_id AND NEW.issued_at <=> OLD.issued_at
               AND NEW.issued_by <=> OLD.issued_by AND NEW.created_by <=> OLD.created_by) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: issued credit notes are immutable; void the credit note instead';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM journal_entries
                   WHERE id = NEW.void_entry_id AND company_id = NEW.company_id AND status = 'posted'
                     AND reversal_of_id = OLD.journal_entry_id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a credit note is voided by posting the reversal of its entry';
    END IF;
    IF EXISTS (SELECT 1 FROM customer_refunds WHERE credit_note_id = OLD.id AND status = 'posted') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a credit note with refunds cannot be voided; void its refunds first';
    END IF;
  END IF;

  IF OLD.status = 'draft' AND NEW.status <> 'draft' THEN
    IF NEW.status <> 'issued' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only issued credit notes can be voided';
    END IF;
    SELECT COUNT(*), COALESCE(SUM(amount), 0), COALESCE(SUM(tax_amount), 0)
      INTO v_lines, v_amount, v_tax
      FROM credit_note_lines WHERE credit_note_id = NEW.id;
    IF v_lines = 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a credit note needs at least one line';
    END IF;
    IF v_amount <> NEW.subtotal OR v_tax <> NEW.tax_total THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit note totals do not match its lines';
    END IF;
    IF NEW.total <= 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a credit note total must be greater than zero';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM journal_entries
                   WHERE id = NEW.journal_entry_id AND company_id = NEW.company_id AND status = 'posted') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an issued credit note needs its posted journal entry';
    END IF;
    IF NEW.invoice_id IS NOT NULL THEN
      SELECT total, status INTO v_inv_total, v_inv_status FROM invoices WHERE id = NEW.invoice_id FOR UPDATE;
      IF v_inv_status <> 'issued' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a credit note can only correct an issued invoice';
      END IF;
      IF (SELECT COALESCE(SUM(total), 0) FROM credit_notes
           WHERE invoice_id = NEW.invoice_id AND status = 'issued' AND id <> NEW.id) + NEW.total > v_inv_total THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit notes cannot exceed the invoice total';
      END IF;
    END IF;
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `credit_notes_bd` BEFORE DELETE ON `credit_notes`
FOR EACH ROW
BEGIN
  IF OLD.status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: issued credit notes cannot be deleted; void the credit note instead';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `credit_note_lines_bi` BEFORE INSERT ON `credit_note_lines`
FOR EACH ROW
BEGIN
  DECLARE v_company BIGINT UNSIGNED;
  DECLARE v_status VARCHAR(10);
  SELECT company_id, status INTO v_company, v_status FROM credit_notes WHERE id = NEW.credit_note_id;
  IF v_status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: cannot add lines to an issued credit note';
  END IF;
  IF (SELECT company_id FROM accounts WHERE id = NEW.revenue_account_id) <> v_company
     OR (NEW.item_id IS NOT NULL AND (SELECT company_id FROM items WHERE id = NEW.item_id) <> v_company) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit note line account or item belongs to another company';
  END IF;
  IF NEW.return_to_stock AND NEW.item_id IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only item lines can return goods to stock';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `credit_note_lines_bu` BEFORE UPDATE ON `credit_note_lines`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit note lines are replaced, not edited';
END;
--> statement-breakpoint

CREATE TRIGGER `credit_note_lines_bd` BEFORE DELETE ON `credit_note_lines`
FOR EACH ROW
BEGIN
  IF (SELECT status FROM credit_notes WHERE id = OLD.credit_note_id) <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: lines of an issued credit note cannot be deleted';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Credit note allocations: insert-only, like payment allocations.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `credit_note_allocations_bi` BEFORE INSERT ON `credit_note_allocations`
FOR EACH ROW
BEGIN
  DECLARE v_cn_company BIGINT UNSIGNED;
  DECLARE v_cn_customer BIGINT UNSIGNED;
  DECLARE v_cn_status VARCHAR(10);
  DECLARE v_cn_date DATE;
  DECLARE v_cn_total DECIMAL(19,4);
  DECLARE v_inv_company BIGINT UNSIGNED;
  DECLARE v_inv_customer BIGINT UNSIGNED;
  DECLARE v_inv_status VARCHAR(10);
  DECLARE v_inv_issue DATE;
  DECLARE v_inv_total DECIMAL(19,4);

  SELECT company_id, customer_id, status, issue_date, total
    INTO v_cn_company, v_cn_customer, v_cn_status, v_cn_date, v_cn_total
    FROM credit_notes WHERE id = NEW.credit_note_id FOR UPDATE;
  SELECT company_id, customer_id, status, issue_date, total
    INTO v_inv_company, v_inv_customer, v_inv_status, v_inv_issue, v_inv_total
    FROM invoices WHERE id = NEW.invoice_id FOR UPDATE;

  IF v_cn_status <> 'issued' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only issued credit notes can be applied';
  END IF;
  IF v_inv_company <> v_cn_company OR v_inv_customer <> v_cn_customer THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a credit note can only be applied to invoices of the same company and customer';
  END IF;
  IF v_inv_status <> 'issued' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit can only be applied to issued invoices';
  END IF;
  IF NEW.applied_date < v_cn_date OR NEW.applied_date < v_inv_issue THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit cannot be applied before the credit note or the invoice date';
  END IF;
  IF (SELECT COALESCE(SUM(a.amount), 0) FROM payment_allocations a
        JOIN customer_payments p ON p.id = a.payment_id
       WHERE a.invoice_id = NEW.invoice_id AND p.status = 'posted')
     + (SELECT COALESCE(SUM(a.amount), 0) FROM credit_note_allocations a
          JOIN credit_notes c ON c.id = a.credit_note_id
         WHERE a.invoice_id = NEW.invoice_id AND c.status = 'issued')
     + NEW.amount > v_inv_total THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payments cannot exceed the invoice total';
  END IF;
  IF (SELECT COALESCE(SUM(amount), 0) FROM credit_note_allocations WHERE credit_note_id = NEW.credit_note_id)
     + (SELECT COALESCE(SUM(amount), 0) FROM customer_refunds WHERE credit_note_id = NEW.credit_note_id AND status = 'posted')
     + NEW.amount > v_cn_total THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocations cannot exceed the credit note total';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `credit_note_allocations_bu` BEFORE UPDATE ON `credit_note_allocations`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit note allocations are immutable';
END;
--> statement-breakpoint

CREATE TRIGGER `credit_note_allocations_bd` BEFORE DELETE ON `credit_note_allocations`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit note allocations cannot be deleted; void the credit note instead';
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Customer refunds: posted at once, from unused credit; voided once.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `customer_refunds_bi` BEFORE INSERT ON `customer_refunds`
FOR EACH ROW
BEGIN
  DECLARE v_src_company BIGINT UNSIGNED;
  DECLARE v_src_customer BIGINT UNSIGNED;
  DECLARE v_src_status VARCHAR(10);
  DECLARE v_src_date DATE;
  DECLARE v_src_amount DECIMAL(19,4);
  DECLARE v_used DECIMAL(25,4);

  IF NEW.status <> 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: refunds are recorded as posted';
  END IF;
  IF (SELECT company_id FROM customers WHERE id = NEW.customer_id) <> NEW.company_id
     OR (SELECT company_id FROM accounts WHERE id = NEW.paid_from_account_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: refund customer and account must belong to the same company';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_entries
                 WHERE id = NEW.journal_entry_id AND company_id = NEW.company_id AND status = 'posted') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a refund needs a posted journal entry of the same company';
  END IF;

  IF NEW.payment_id IS NOT NULL THEN
    SELECT company_id, customer_id, IF(status = 'posted', 'ok', status), payment_date, amount
      INTO v_src_company, v_src_customer, v_src_status, v_src_date, v_src_amount
      FROM customer_payments WHERE id = NEW.payment_id FOR UPDATE;
    SET v_used = (SELECT COALESCE(SUM(amount), 0) FROM payment_allocations WHERE payment_id = NEW.payment_id)
               + (SELECT COALESCE(SUM(amount), 0) FROM customer_refunds WHERE payment_id = NEW.payment_id AND status = 'posted');
  ELSE
    SELECT company_id, customer_id, IF(status = 'issued', 'ok', status), issue_date, total
      INTO v_src_company, v_src_customer, v_src_status, v_src_date, v_src_amount
      FROM credit_notes WHERE id = NEW.credit_note_id FOR UPDATE;
    SET v_used = (SELECT COALESCE(SUM(amount), 0) FROM credit_note_allocations WHERE credit_note_id = NEW.credit_note_id)
               + (SELECT COALESCE(SUM(amount), 0) FROM customer_refunds WHERE credit_note_id = NEW.credit_note_id AND status = 'posted');
  END IF;

  IF v_src_company <> NEW.company_id OR v_src_customer <> NEW.customer_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a refund must come from credit of the same customer';
  END IF;
  IF v_src_status <> 'ok' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a void payment or credit note cannot be refunded';
  END IF;
  IF NEW.refund_date < v_src_date THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a refund cannot be dated before its credit';
  END IF;
  IF v_used + NEW.amount > v_src_amount THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a refund cannot exceed the unused credit';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `customer_refunds_bu` BEFORE UPDATE ON `customer_refunds`
FOR EACH ROW
BEGIN
  IF OLD.status = 'void' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: void refunds are immutable';
  END IF;
  IF NEW.status <> 'void'
     OR NOT (NEW.company_id <=> OLD.company_id AND NEW.refund_number <=> OLD.refund_number
             AND NEW.customer_id <=> OLD.customer_id AND NEW.refund_date <=> OLD.refund_date
             AND NEW.paid_from_account_id <=> OLD.paid_from_account_id AND NEW.method <=> OLD.method
             AND NEW.reference <=> OLD.reference AND NEW.notes <=> OLD.notes AND NEW.amount <=> OLD.amount
             AND NEW.payment_id <=> OLD.payment_id AND NEW.credit_note_id <=> OLD.credit_note_id
             AND NEW.journal_entry_id <=> OLD.journal_entry_id AND NEW.created_by <=> OLD.created_by
             AND NEW.created_at <=> OLD.created_at) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posted refunds are immutable; void the refund instead';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_entries
                 WHERE id = NEW.void_entry_id AND company_id = NEW.company_id AND status = 'posted'
                   AND reversal_of_id = OLD.journal_entry_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a refund is voided by posting the reversal of its entry';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `customer_refunds_bd` BEFORE DELETE ON `customer_refunds`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: refunds cannot be deleted; void the refund instead';
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Stock returned on credit notes belongs to the credit note's company.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `stock_moves_credit_note_bi` BEFORE INSERT ON `stock_moves`
FOR EACH ROW
PRECEDES `stock_moves_bi`
BEGIN
  IF NEW.kind IN ('return', 'return_void') AND NEW.credit_note_id IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: returns need their credit note';
  END IF;
  IF NEW.credit_note_id IS NOT NULL
     AND (SELECT company_id FROM credit_notes WHERE id = NEW.credit_note_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit note stock moves must belong to the same company';
  END IF;
END;
