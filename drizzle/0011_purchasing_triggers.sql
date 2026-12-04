-- Purchasing: database guards duplicating src/lib/purchasing.
-- Bills are born as drafts (or posted together with their stock receipt),
-- become immutable once posted and are corrected by voiding. Supplier
-- payments are posted at once and corrected only by voiding; allocations are
-- insert-only and never take a bill beyond its total. A bill with posted
-- payments cannot be voided, and neither can the receipt it came from.

CREATE TRIGGER `bills_bi` BEFORE INSERT ON `bills`
FOR EACH ROW
BEGIN
  IF (SELECT company_id FROM suppliers WHERE id = NEW.supplier_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: bill supplier belongs to another company';
  END IF;
  IF NEW.status = 'posted' AND NEW.receipt_id IS NOT NULL THEN
    -- A receipt on account: the bill mirrors the posted receipt and shares its entry.
    IF NOT EXISTS (SELECT 1 FROM stock_receipts r JOIN companies c ON c.id = r.company_id
                    WHERE r.id = NEW.receipt_id AND r.status = 'posted' AND r.company_id = NEW.company_id
                      AND r.supplier_id = NEW.supplier_id AND r.journal_entry_id = NEW.journal_entry_id
                      AND r.total = NEW.total AND r.receipt_date = NEW.bill_date
                      AND r.credit_account_id = c.payable_account_id)
       OR NEW.tax_total <> 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a receipt bill must match its posted receipt on Accounts Payable';
    END IF;
  ELSEIF NEW.status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: bills must be created as drafts, then posted';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `bills_bu` BEFORE UPDATE ON `bills`
FOR EACH ROW
BEGIN
  DECLARE v_lines INT DEFAULT 0;
  DECLARE v_amount DECIMAL(25,4) DEFAULT 0;
  DECLARE v_tax DECIMAL(25,4) DEFAULT 0;

  IF NEW.company_id <> OLD.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a bill cannot move to another company';
  END IF;
  IF OLD.status = 'void' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: void bills are immutable';
  END IF;

  IF OLD.status = 'posted' THEN
    IF NEW.status <> 'void'
       OR NOT (NEW.supplier_id <=> OLD.supplier_id AND NEW.bill_number <=> OLD.bill_number
               AND NEW.bill_date <=> OLD.bill_date AND NEW.due_date <=> OLD.due_date
               AND NEW.supplier_reference <=> OLD.supplier_reference AND NEW.notes <=> OLD.notes
               AND NEW.subtotal <=> OLD.subtotal AND NEW.tax_total <=> OLD.tax_total AND NEW.total <=> OLD.total
               AND NEW.receipt_id <=> OLD.receipt_id AND NEW.journal_entry_id <=> OLD.journal_entry_id
               AND NEW.posted_at <=> OLD.posted_at AND NEW.posted_by <=> OLD.posted_by
               AND NEW.created_by <=> OLD.created_by) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posted bills are immutable; void the bill instead';
    END IF;
    IF EXISTS (SELECT 1 FROM supplier_payment_allocations a
                 JOIN supplier_payments p ON p.id = a.payment_id
                WHERE a.bill_id = OLD.id AND p.status = 'posted') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a bill with payments cannot be voided; void its payments first';
    END IF;
    -- Receipt bills are voided by the receipt's reversal, which reverses the same entry.
    IF NOT EXISTS (SELECT 1 FROM journal_entries
                   WHERE id = NEW.void_entry_id AND company_id = NEW.company_id AND status = 'posted'
                     AND reversal_of_id = OLD.journal_entry_id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a bill is voided by posting the reversal of its entry';
    END IF;
  END IF;

  IF OLD.status = 'draft' THEN
    IF NEW.receipt_id IS NOT NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a draft bill cannot be linked to a receipt';
    END IF;
    IF (SELECT company_id FROM suppliers WHERE id = NEW.supplier_id) <> NEW.company_id THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: bill supplier belongs to another company';
    END IF;
    IF NEW.status = 'void' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only posted bills can be voided';
    END IF;
    IF NEW.status = 'posted' THEN
      SELECT COUNT(*), COALESCE(SUM(amount), 0), COALESCE(SUM(tax_amount), 0)
        INTO v_lines, v_amount, v_tax
        FROM bill_lines WHERE bill_id = NEW.id;
      IF v_lines = 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a bill needs at least one line';
      END IF;
      IF v_amount <> NEW.subtotal OR v_tax <> NEW.tax_total THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: bill totals do not match its lines';
      END IF;
      IF NEW.total <= 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a bill total must be greater than zero';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM journal_entries
                     WHERE id = NEW.journal_entry_id AND company_id = NEW.company_id AND status = 'posted') THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a posted bill needs its posted journal entry';
      END IF;
    END IF;
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `bills_bd` BEFORE DELETE ON `bills`
FOR EACH ROW
BEGIN
  IF OLD.status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posted bills cannot be deleted; void the bill instead';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `bill_lines_bi` BEFORE INSERT ON `bill_lines`
FOR EACH ROW
BEGIN
  IF (SELECT status FROM bills WHERE id = NEW.bill_id) <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: cannot add lines to a posted bill';
  END IF;
  IF (SELECT company_id FROM accounts WHERE id = NEW.account_id) <> (SELECT company_id FROM bills WHERE id = NEW.bill_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: bill line account belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `bill_lines_bu` BEFORE UPDATE ON `bill_lines`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: bill lines are replaced, not edited';
END;
--> statement-breakpoint

CREATE TRIGGER `bill_lines_bd` BEFORE DELETE ON `bill_lines`
FOR EACH ROW
BEGIN
  IF (SELECT status FROM bills WHERE id = OLD.bill_id) <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: lines of a posted bill cannot be deleted';
  END IF;
END;
--> statement-breakpoint

-- A receipt with a posted bill is voided only together with it (bill first).
CREATE TRIGGER `stock_receipts_bills_bu` BEFORE UPDATE ON `stock_receipts`
FOR EACH ROW
BEGIN
  IF OLD.status = 'posted' AND NEW.status = 'void'
     AND EXISTS (SELECT 1 FROM bills WHERE receipt_id = OLD.id AND status = 'posted') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: void the receipt''s bill in the same transaction';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_payments_bi` BEFORE INSERT ON `supplier_payments`
FOR EACH ROW
BEGIN
  IF NEW.status <> 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier payments are recorded as posted';
  END IF;
  IF (SELECT company_id FROM suppliers WHERE id = NEW.supplier_id) <> NEW.company_id
     OR (SELECT company_id FROM accounts WHERE id = NEW.paid_from_account_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payment supplier and account must belong to the same company';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_entries
                 WHERE id = NEW.journal_entry_id AND company_id = NEW.company_id AND status = 'posted') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier payment needs a posted journal entry of the same company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_payments_bu` BEFORE UPDATE ON `supplier_payments`
FOR EACH ROW
BEGIN
  IF OLD.status = 'void' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: void supplier payments are immutable';
  END IF;
  IF NEW.status <> 'void'
     OR NOT (NEW.company_id <=> OLD.company_id AND NEW.payment_number <=> OLD.payment_number
             AND NEW.supplier_id <=> OLD.supplier_id AND NEW.payment_date <=> OLD.payment_date
             AND NEW.paid_from_account_id <=> OLD.paid_from_account_id AND NEW.method <=> OLD.method
             AND NEW.reference <=> OLD.reference AND NEW.notes <=> OLD.notes AND NEW.amount <=> OLD.amount
             AND NEW.journal_entry_id <=> OLD.journal_entry_id AND NEW.created_by <=> OLD.created_by
             AND NEW.created_at <=> OLD.created_at) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posted supplier payments are immutable; void the payment instead';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_entries
                 WHERE id = NEW.void_entry_id AND company_id = NEW.company_id AND status = 'posted'
                   AND reversal_of_id = OLD.journal_entry_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier payment is voided by posting the reversal of its entry';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_payments_bd` BEFORE DELETE ON `supplier_payments`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier payments cannot be deleted; void the payment instead';
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_payment_allocations_bi` BEFORE INSERT ON `supplier_payment_allocations`
FOR EACH ROW
BEGIN
  DECLARE v_pay_company BIGINT UNSIGNED;
  DECLARE v_pay_supplier BIGINT UNSIGNED;
  DECLARE v_pay_status VARCHAR(10);
  DECLARE v_pay_date DATE;
  DECLARE v_pay_amount DECIMAL(19,4);
  DECLARE v_bill_company BIGINT UNSIGNED;
  DECLARE v_bill_supplier BIGINT UNSIGNED;
  DECLARE v_bill_status VARCHAR(10);
  DECLARE v_bill_date DATE;
  DECLARE v_bill_total DECIMAL(19,4);

  SELECT company_id, supplier_id, status, payment_date, amount
    INTO v_pay_company, v_pay_supplier, v_pay_status, v_pay_date, v_pay_amount
    FROM supplier_payments WHERE id = NEW.payment_id FOR UPDATE;
  SELECT company_id, supplier_id, status, bill_date, total
    INTO v_bill_company, v_bill_supplier, v_bill_status, v_bill_date, v_bill_total
    FROM bills WHERE id = NEW.bill_id FOR UPDATE;

  IF v_pay_status <> 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a void supplier payment cannot be applied';
  END IF;
  IF v_bill_company <> v_pay_company OR v_bill_supplier <> v_pay_supplier THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a payment can only be applied to bills of the same company and supplier';
  END IF;
  IF v_bill_status <> 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payments can only be applied to posted bills';
  END IF;
  IF v_pay_date < v_bill_date THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a payment cannot be dated before the bill it pays';
  END IF;
  IF (SELECT COALESCE(SUM(a.amount), 0) FROM supplier_payment_allocations a
        JOIN supplier_payments p ON p.id = a.payment_id
       WHERE a.bill_id = NEW.bill_id AND p.status = 'posted') + NEW.amount > v_bill_total THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payments cannot exceed the bill total';
  END IF;
  IF (SELECT COALESCE(SUM(amount), 0) FROM supplier_payment_allocations WHERE payment_id = NEW.payment_id)
     + NEW.amount > v_pay_amount THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocations cannot exceed the payment amount';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_payment_allocations_bu` BEFORE UPDATE ON `supplier_payment_allocations`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier payment allocations are immutable';
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_payment_allocations_bd` BEFORE DELETE ON `supplier_payment_allocations`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier payment allocations cannot be deleted; void the payment instead';
END;
