-- Customer payments: database guards duplicating src/lib/invoicing/payments.ts.
-- Payments are posted at once and corrected only by voiding. Allocations are
-- insert-only; an invoice can never be paid beyond its total, and an invoice
-- with posted payments cannot be voided.

CREATE TRIGGER `customer_payments_bi` BEFORE INSERT ON `customer_payments`
FOR EACH ROW
BEGIN
  IF NEW.status <> 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payments are recorded as posted';
  END IF;
  IF (SELECT company_id FROM customers WHERE id = NEW.customer_id) <> NEW.company_id
     OR (SELECT company_id FROM accounts WHERE id = NEW.deposit_account_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payment customer and deposit account must belong to the same company';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_entries
                 WHERE id = NEW.journal_entry_id AND company_id = NEW.company_id AND status = 'posted') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a payment needs a posted journal entry of the same company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `customer_payments_bu` BEFORE UPDATE ON `customer_payments`
FOR EACH ROW
BEGIN
  IF OLD.status = 'void' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: void payments are immutable';
  END IF;
  IF NEW.status <> 'void'
     OR NOT (NEW.company_id <=> OLD.company_id AND NEW.payment_number <=> OLD.payment_number
             AND NEW.customer_id <=> OLD.customer_id AND NEW.payment_date <=> OLD.payment_date
             AND NEW.deposit_account_id <=> OLD.deposit_account_id AND NEW.method <=> OLD.method
             AND NEW.reference <=> OLD.reference AND NEW.notes <=> OLD.notes AND NEW.amount <=> OLD.amount
             AND NEW.journal_entry_id <=> OLD.journal_entry_id AND NEW.created_by <=> OLD.created_by
             AND NEW.created_at <=> OLD.created_at) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posted payments are immutable; void the payment instead';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_entries
                 WHERE id = NEW.void_entry_id AND company_id = NEW.company_id AND status = 'posted'
                   AND reversal_of_id = OLD.journal_entry_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a payment is voided by posting the reversal of its entry';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `customer_payments_bd` BEFORE DELETE ON `customer_payments`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payments cannot be deleted; void the payment instead';
END;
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
  IF v_pay_date < v_inv_issue THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a payment cannot be dated before the invoice it pays';
  END IF;
  IF (SELECT COALESCE(SUM(a.amount), 0) FROM payment_allocations a
        JOIN customer_payments p ON p.id = a.payment_id
       WHERE a.invoice_id = NEW.invoice_id AND p.status = 'posted') + NEW.amount > v_inv_total THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payments cannot exceed the invoice total';
  END IF;
  IF (SELECT COALESCE(SUM(amount), 0) FROM payment_allocations WHERE payment_id = NEW.payment_id)
     + NEW.amount > v_pay_amount THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocations cannot exceed the payment amount';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `payment_allocations_bu` BEFORE UPDATE ON `payment_allocations`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payment allocations are immutable';
END;
--> statement-breakpoint

CREATE TRIGGER `payment_allocations_bd` BEFORE DELETE ON `payment_allocations`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payment allocations cannot be deleted; void the payment instead';
END;
--> statement-breakpoint

-- A second BEFORE UPDATE trigger on invoices (MariaDB runs them in order).
CREATE TRIGGER `invoices_payments_bu` BEFORE UPDATE ON `invoices`
FOR EACH ROW
BEGIN
  IF OLD.status = 'issued' AND NEW.status = 'void'
     AND EXISTS (SELECT 1 FROM payment_allocations a
                   JOIN customer_payments p ON p.id = a.payment_id
                  WHERE a.invoice_id = OLD.id AND p.status = 'posted') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an invoice with payments cannot be voided; void its payments first';
  END IF;
END;
