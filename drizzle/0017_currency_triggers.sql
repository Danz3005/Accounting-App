-- Multiple currencies: database guards duplicating src/lib/currency and the
-- currency rules in invoicing, purchasing, inventory receipts and banking.
--
-- A NULL currency always means the company's base currency. The ledger is in
-- base currency; a foreign document keeps its own amounts, the rate it was
-- booked at and its base value, and none of the three changes once posted.
-- These triggers are added next to the existing ones (MariaDB runs several
-- triggers per event, in the order they were created); only the two banking
-- triggers that compare amounts with the bank are replaced.

-- ---------------------------------------------------------------------------
-- Currencies of a company
-- ---------------------------------------------------------------------------
CREATE TRIGGER `company_currencies_bi` BEFORE INSERT ON `company_currencies`
FOR EACH ROW
BEGIN
  IF NEW.currency = (SELECT base_currency FROM companies WHERE id = NEW.company_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the base currency is not a foreign currency';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `company_currencies_bu` BEFORE UPDATE ON `company_currencies`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a currency cannot be changed; remove it and add another';
END;
--> statement-breakpoint

CREATE TRIGGER `company_currencies_bd` BEFORE DELETE ON `company_currencies`
FOR EACH ROW
BEGIN
  IF EXISTS (SELECT 1 FROM customers WHERE company_id = OLD.company_id AND currency = OLD.currency)
     OR EXISTS (SELECT 1 FROM suppliers WHERE company_id = OLD.company_id AND currency = OLD.currency)
     OR EXISTS (SELECT 1 FROM accounts WHERE company_id = OLD.company_id AND currency = OLD.currency) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a currency used by a customer, supplier or account cannot be removed';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `companies_currency_bu` BEFORE UPDATE ON `companies`
FOR EACH ROW
BEGIN
  IF NEW.base_currency <> OLD.base_currency THEN
    IF EXISTS (SELECT 1 FROM journal_entries WHERE company_id = OLD.id AND status = 'posted') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the base currency cannot change once entries are posted';
    END IF;
    IF EXISTS (SELECT 1 FROM company_currencies WHERE company_id = OLD.id AND currency = NEW.base_currency) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the base currency cannot be one of the foreign currencies';
    END IF;
  END IF;
  IF NEW.fx_gain_loss_account_id IS NOT NULL AND NOT (NEW.fx_gain_loss_account_id <=> OLD.fx_gain_loss_account_id)
     AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = NEW.fx_gain_loss_account_id AND company_id = NEW.id
                        AND is_postable = 1 AND is_control = 0 AND type IN ('income', 'expense')) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the exchange gain/loss account must be a postable income or expense account';
  END IF;
  IF NEW.fx_unrealised_account_id IS NOT NULL AND NOT (NEW.fx_unrealised_account_id <=> OLD.fx_unrealised_account_id)
     AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = NEW.fx_unrealised_account_id AND company_id = NEW.id
                        AND is_postable = 1 AND is_control = 0 AND type IN ('income', 'expense')) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the unrealised exchange account must be a postable income or expense account';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Accounts kept in a foreign currency (foreign bank accounts)
-- ---------------------------------------------------------------------------
CREATE TRIGGER `accounts_currency_bi` BEFORE INSERT ON `accounts`
FOR EACH ROW
BEGIN
  IF NEW.currency IS NOT NULL
     AND (NEW.type <> 'asset' OR NEW.is_control = 1
          OR NOT EXISTS (SELECT 1 FROM company_currencies WHERE company_id = NEW.company_id AND currency = NEW.currency)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only an asset account can be kept in one of the company''s foreign currencies';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `accounts_currency_bu` BEFORE UPDATE ON `accounts`
FOR EACH ROW
BEGIN
  IF NOT (NEW.currency <=> OLD.currency) THEN
    IF EXISTS (SELECT 1 FROM journal_lines WHERE account_id = OLD.id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an account''s currency cannot change once it has entries';
    END IF;
    IF NEW.currency IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM company_currencies WHERE company_id = NEW.company_id AND currency = NEW.currency) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the account currency is not one of the company''s currencies';
    END IF;
  END IF;
  IF NEW.currency IS NOT NULL
     AND (NEW.type <> 'asset' OR NEW.is_control = 1
          OR NEW.id <=> (SELECT receivable_account_id FROM companies WHERE id = NEW.company_id)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only a cash or bank asset account can be kept in a foreign currency';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Journal entries: foreign amounts on lines, checked when the entry is posted
-- (drafts may be incomplete). A line on a foreign account carries that
-- account's currency; any other line with a currency is on the receivable or
-- payable account.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `journal_entries_currency_bu` BEFORE UPDATE ON `journal_entries`
FOR EACH ROW
BEGIN
  DECLARE v_ar BIGINT UNSIGNED;
  DECLARE v_ap BIGINT UNSIGNED;

  IF OLD.status = 'draft' AND NEW.status = 'posted' THEN
    SELECT receivable_account_id, payable_account_id INTO v_ar, v_ap FROM companies WHERE id = NEW.company_id;
    IF EXISTS (SELECT 1 FROM journal_lines l
                 JOIN accounts a ON a.id = l.account_id
                WHERE l.entry_id = NEW.id AND a.currency IS NOT NULL AND NOT (l.currency <=> a.currency)) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a line on a foreign-currency account needs the amount in that currency';
    END IF;
    IF EXISTS (SELECT 1 FROM journal_lines l
                 JOIN accounts a ON a.id = l.account_id
                WHERE l.entry_id = NEW.id AND a.currency IS NULL AND l.currency IS NOT NULL
                  AND NOT (a.id <=> v_ar OR a.id <=> v_ap)) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only receivable, payable and foreign-account lines can carry a foreign amount';
    END IF;
    IF EXISTS (SELECT 1 FROM journal_lines l
                WHERE l.entry_id = NEW.id AND l.currency IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM company_currencies c
                                   WHERE c.company_id = NEW.company_id AND c.currency = l.currency)) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a line is in a currency the company does not use';
    END IF;
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Customers and suppliers: one currency each, fixed once they have documents
-- ---------------------------------------------------------------------------
CREATE TRIGGER `customers_currency_bi` BEFORE INSERT ON `customers`
FOR EACH ROW
BEGIN
  IF NEW.currency IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM company_currencies WHERE company_id = NEW.company_id AND currency = NEW.currency) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the customer currency is not one of the company''s currencies';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `customers_currency_bu` BEFORE UPDATE ON `customers`
FOR EACH ROW
BEGIN
  IF NOT (NEW.currency <=> OLD.currency) THEN
    IF EXISTS (SELECT 1 FROM invoices WHERE customer_id = OLD.id)
       OR EXISTS (SELECT 1 FROM credit_notes WHERE customer_id = OLD.id)
       OR EXISTS (SELECT 1 FROM customer_payments WHERE customer_id = OLD.id)
       OR EXISTS (SELECT 1 FROM customer_refunds WHERE customer_id = OLD.id)
       OR EXISTS (SELECT 1 FROM recurring_invoices WHERE customer_id = OLD.id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a customer''s currency cannot change once they have documents';
    END IF;
    IF NEW.currency IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM company_currencies WHERE company_id = NEW.company_id AND currency = NEW.currency) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the customer currency is not one of the company''s currencies';
    END IF;
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `suppliers_currency_bi` BEFORE INSERT ON `suppliers`
FOR EACH ROW
BEGIN
  IF NEW.currency IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM company_currencies WHERE company_id = NEW.company_id AND currency = NEW.currency) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the supplier currency is not one of the company''s currencies';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `suppliers_currency_bu` BEFORE UPDATE ON `suppliers`
FOR EACH ROW
BEGIN
  IF NOT (NEW.currency <=> OLD.currency) THEN
    IF EXISTS (SELECT 1 FROM bills WHERE supplier_id = OLD.id)
       OR EXISTS (SELECT 1 FROM stock_receipts WHERE supplier_id = OLD.id)
       OR EXISTS (SELECT 1 FROM supplier_payments WHERE supplier_id = OLD.id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier''s currency cannot change once they have documents';
    END IF;
    IF NEW.currency IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM company_currencies WHERE company_id = NEW.company_id AND currency = NEW.currency) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the supplier currency is not one of the company''s currencies';
    END IF;
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Invoices: in the customer's currency; issued with a rate and a base value
-- ---------------------------------------------------------------------------
CREATE TRIGGER `invoices_currency_bi` BEFORE INSERT ON `invoices`
FOR EACH ROW
BEGIN
  IF NOT (NEW.currency <=> (SELECT currency FROM customers WHERE id = NEW.customer_id)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an invoice is in its customer''s currency';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `invoices_currency_bu` BEFORE UPDATE ON `invoices`
FOR EACH ROW
BEGIN
  IF OLD.status <> 'draft' THEN
    IF NOT (NEW.currency <=> OLD.currency AND NEW.exchange_rate <=> OLD.exchange_rate AND NEW.base_total <=> OLD.base_total) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an issued invoice keeps its currency, rate and base value';
    END IF;
  ELSE
    IF NOT (NEW.currency <=> (SELECT currency FROM customers WHERE id = NEW.customer_id)) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an invoice is in its customer''s currency';
    END IF;
    IF NEW.status = 'issued' THEN
      IF NEW.currency IS NULL AND (NEW.exchange_rate IS NOT NULL OR NEW.base_total <> NEW.total) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a base-currency invoice has no rate and its base value is its total';
      END IF;
      IF NEW.currency IS NOT NULL AND (NEW.exchange_rate IS NULL OR NEW.exchange_rate <= 0 OR NEW.base_total <= 0) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a foreign invoice is issued with its rate and base value';
      END IF;
    END IF;
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Credit notes: as invoices; linked to an invoice they take its rate
-- ---------------------------------------------------------------------------
CREATE TRIGGER `credit_notes_currency_bi` BEFORE INSERT ON `credit_notes`
FOR EACH ROW
BEGIN
  IF NOT (NEW.currency <=> (SELECT currency FROM customers WHERE id = NEW.customer_id)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a credit note is in its customer''s currency';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `credit_notes_currency_bu` BEFORE UPDATE ON `credit_notes`
FOR EACH ROW
BEGIN
  IF OLD.status <> 'draft' THEN
    IF NOT (NEW.currency <=> OLD.currency AND NEW.exchange_rate <=> OLD.exchange_rate AND NEW.base_total <=> OLD.base_total) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an issued credit note keeps its currency, rate and base value';
    END IF;
  ELSE
    IF NOT (NEW.currency <=> (SELECT currency FROM customers WHERE id = NEW.customer_id)) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a credit note is in its customer''s currency';
    END IF;
    IF NEW.status = 'issued' THEN
      IF NEW.currency IS NULL AND (NEW.exchange_rate IS NOT NULL OR NEW.base_total <> NEW.total) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a base-currency credit note has no rate and its base value is its total';
      END IF;
      IF NEW.currency IS NOT NULL AND (NEW.exchange_rate IS NULL OR NEW.exchange_rate <= 0 OR NEW.base_total <= 0) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a foreign credit note is issued with its rate and base value';
      END IF;
      IF NEW.currency IS NOT NULL AND NEW.invoice_id IS NOT NULL
         AND NOT (NEW.exchange_rate <=> (SELECT exchange_rate FROM invoices WHERE id = NEW.invoice_id)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a credit note on an invoice is booked at that invoice''s rate';
      END IF;
    END IF;
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Bills: in the supplier's currency. A receipt bill (inserted posted) copies
-- the receipt's currency, rate and base value.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `bills_currency_bi` BEFORE INSERT ON `bills`
FOR EACH ROW
BEGIN
  IF NOT (NEW.currency <=> (SELECT currency FROM suppliers WHERE id = NEW.supplier_id)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a bill is in its supplier''s currency';
  END IF;
  IF NEW.status = 'posted' THEN
    IF NEW.currency IS NULL AND (NEW.exchange_rate IS NOT NULL OR NEW.base_total <> NEW.total) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a base-currency bill has no rate and its base value is its total';
    END IF;
    IF NEW.currency IS NOT NULL AND (NEW.exchange_rate IS NULL OR NEW.exchange_rate <= 0 OR NEW.base_total <= 0) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a foreign bill is posted with its rate and base value';
    END IF;
    IF NEW.receipt_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM stock_receipts r
                        WHERE r.id = NEW.receipt_id AND r.currency <=> NEW.currency
                          AND r.exchange_rate <=> NEW.exchange_rate AND r.base_total = NEW.base_total) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a receipt bill takes the receipt''s currency, rate and base value';
    END IF;
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `bills_currency_bu` BEFORE UPDATE ON `bills`
FOR EACH ROW
BEGIN
  IF OLD.status <> 'draft' THEN
    IF NOT (NEW.currency <=> OLD.currency AND NEW.exchange_rate <=> OLD.exchange_rate AND NEW.base_total <=> OLD.base_total) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a posted bill keeps its currency, rate and base value';
    END IF;
  ELSE
    IF NOT (NEW.currency <=> (SELECT currency FROM suppliers WHERE id = NEW.supplier_id)) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a bill is in its supplier''s currency';
    END IF;
    IF NEW.status = 'posted' THEN
      IF NEW.currency IS NULL AND (NEW.exchange_rate IS NOT NULL OR NEW.base_total <> NEW.total) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a base-currency bill has no rate and its base value is its total';
      END IF;
      IF NEW.currency IS NOT NULL AND (NEW.exchange_rate IS NULL OR NEW.exchange_rate <= 0 OR NEW.base_total <= 0) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a foreign bill is posted with its rate and base value';
      END IF;
    END IF;
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Stock receipts: unit costs in the supplier's currency, stock in base
-- currency. A foreign receipt is always on Accounts Payable.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `stock_receipts_currency_bi` BEFORE INSERT ON `stock_receipts`
FOR EACH ROW
BEGIN
  IF NOT (NEW.currency <=> (SELECT currency FROM suppliers WHERE id = NEW.supplier_id)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a stock receipt is in its supplier''s currency';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `stock_receipts_currency_bu` BEFORE UPDATE ON `stock_receipts`
FOR EACH ROW
BEGIN
  IF OLD.status <> 'draft' THEN
    IF NOT (NEW.currency <=> OLD.currency AND NEW.exchange_rate <=> OLD.exchange_rate AND NEW.base_total <=> OLD.base_total) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a posted receipt keeps its currency, rate and base value';
    END IF;
  ELSE
    IF NOT (NEW.currency <=> (SELECT currency FROM suppliers WHERE id = NEW.supplier_id)) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a stock receipt is in its supplier''s currency';
    END IF;
    IF NEW.status = 'posted' THEN
      IF NEW.currency IS NULL AND (NEW.exchange_rate IS NOT NULL OR NEW.base_total <> NEW.total) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a base-currency receipt has no rate and its base value is its total';
      END IF;
      IF NEW.currency IS NOT NULL AND (NEW.exchange_rate IS NULL OR NEW.exchange_rate <= 0 OR NEW.base_total <= 0) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a foreign receipt is posted with its rate and base value';
      END IF;
      IF NEW.currency IS NOT NULL
         AND NOT (NEW.credit_account_id <=> (SELECT payable_account_id FROM companies WHERE id = NEW.company_id)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a receipt from a foreign supplier goes on Accounts Payable';
      END IF;
      IF (SELECT COALESCE(SUM(base_amount), 0) FROM stock_receipt_lines WHERE receipt_id = NEW.id) <> NEW.base_total THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the receipt''s base value does not match its lines';
      END IF;
    END IF;
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Customer payments: in the customer's currency, into an account in that
-- currency or in the base currency
-- ---------------------------------------------------------------------------
CREATE TRIGGER `customer_payments_currency_bi` BEFORE INSERT ON `customer_payments`
FOR EACH ROW
BEGIN
  DECLARE v_account_currency CHAR(3);

  IF NOT (NEW.currency <=> (SELECT currency FROM customers WHERE id = NEW.customer_id)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a payment is in its customer''s currency';
  END IF;
  SELECT currency INTO v_account_currency FROM accounts WHERE id = NEW.deposit_account_id;
  IF v_account_currency IS NOT NULL AND NOT (v_account_currency <=> NEW.currency) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the deposit account is in the payment''s currency or the base currency';
  END IF;
  -- In the base currency the rate is 1 and the base value is the amount itself.
  IF NEW.currency IS NULL THEN
    SET NEW.exchange_rate = 1, NEW.base_amount = NEW.amount;
  END IF;
  IF NEW.exchange_rate <= 0 OR NEW.base_amount <= 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a payment needs a positive rate and base value';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `customer_payments_currency_bu` BEFORE UPDATE ON `customer_payments`
FOR EACH ROW
BEGIN
  IF NOT (NEW.currency <=> OLD.currency AND NEW.exchange_rate <=> OLD.exchange_rate AND NEW.base_amount <=> OLD.base_amount) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a payment keeps its currency, rate and base value';
  END IF;
END;
--> statement-breakpoint

-- Allocations keep two base values: the invoice's booked value settled and
-- the share of the payment's (or credit note's) value used. For base-currency
-- documents the database fills them in: they are the amount.
CREATE TRIGGER `payment_allocations_base_bi` BEFORE INSERT ON `payment_allocations`
FOR EACH ROW
BEGIN
  DECLARE v_currency CHAR(3);
  DECLARE v_company BIGINT UNSIGNED;
  DECLARE v_pay_base DECIMAL(19,4);

  SELECT currency, company_id, base_amount INTO v_currency, v_company, v_pay_base
    FROM customer_payments WHERE id = NEW.payment_id;
  IF NEW.base_amount < 0 OR NEW.source_base_amount < 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocation base values cannot be negative';
  END IF;
  -- In the base currency both values are the amount itself.
  IF v_currency IS NULL THEN
    SET NEW.base_amount = NEW.amount, NEW.source_base_amount = NEW.amount;
    IF NEW.fx_entry_id IS NOT NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a base-currency allocation has no exchange difference';
    END IF;
  END IF;
  IF NEW.fx_entry_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM journal_entries
                      WHERE id = NEW.fx_entry_id AND company_id = v_company AND status = 'posted') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the exchange difference entry must be a posted entry of the same company';
  END IF;
  IF (SELECT COALESCE(SUM(a.base_amount), 0) FROM payment_allocations a
        JOIN customer_payments p ON p.id = a.payment_id
       WHERE a.invoice_id = NEW.invoice_id AND p.status = 'posted')
     + (SELECT COALESCE(SUM(a.base_amount), 0) FROM credit_note_allocations a
          JOIN credit_notes c ON c.id = a.credit_note_id
         WHERE a.invoice_id = NEW.invoice_id AND c.status = 'issued')
     + NEW.base_amount > (SELECT base_total FROM invoices WHERE id = NEW.invoice_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocations cannot settle more than the invoice''s base value';
  END IF;
  IF (SELECT COALESCE(SUM(source_base_amount), 0) FROM payment_allocations WHERE payment_id = NEW.payment_id)
     + (SELECT COALESCE(SUM(source_base_amount), 0) FROM customer_refunds
         WHERE payment_id = NEW.payment_id AND status = 'posted')
     + NEW.source_base_amount > v_pay_base THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocations cannot use more than the payment''s base value';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `credit_note_allocations_base_bi` BEFORE INSERT ON `credit_note_allocations`
FOR EACH ROW
BEGIN
  DECLARE v_currency CHAR(3);
  DECLARE v_company BIGINT UNSIGNED;
  DECLARE v_note_base DECIMAL(19,4);

  SELECT currency, company_id, base_total INTO v_currency, v_company, v_note_base
    FROM credit_notes WHERE id = NEW.credit_note_id;
  IF NEW.base_amount < 0 OR NEW.source_base_amount < 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocation base values cannot be negative';
  END IF;
  -- In the base currency both values are the amount itself.
  IF v_currency IS NULL THEN
    SET NEW.base_amount = NEW.amount, NEW.source_base_amount = NEW.amount;
    IF NEW.fx_entry_id IS NOT NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a base-currency allocation has no exchange difference';
    END IF;
  END IF;
  IF NEW.fx_entry_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM journal_entries
                      WHERE id = NEW.fx_entry_id AND company_id = v_company AND status = 'posted') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the exchange difference entry must be a posted entry of the same company';
  END IF;
  IF (SELECT COALESCE(SUM(a.base_amount), 0) FROM payment_allocations a
        JOIN customer_payments p ON p.id = a.payment_id
       WHERE a.invoice_id = NEW.invoice_id AND p.status = 'posted')
     + (SELECT COALESCE(SUM(a.base_amount), 0) FROM credit_note_allocations a
          JOIN credit_notes c ON c.id = a.credit_note_id
         WHERE a.invoice_id = NEW.invoice_id AND c.status = 'issued')
     + NEW.base_amount > (SELECT base_total FROM invoices WHERE id = NEW.invoice_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocations cannot settle more than the invoice''s base value';
  END IF;
  IF (SELECT COALESCE(SUM(source_base_amount), 0) FROM credit_note_allocations WHERE credit_note_id = NEW.credit_note_id)
     + (SELECT COALESCE(SUM(source_base_amount), 0) FROM customer_refunds
         WHERE credit_note_id = NEW.credit_note_id AND status = 'posted')
     + NEW.source_base_amount > v_note_base THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocations cannot use more than the credit note''s base value';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Refunds: in the customer's currency, from an account in that currency or
-- in the base currency, never above the base value left of the credit
-- ---------------------------------------------------------------------------
CREATE TRIGGER `customer_refunds_currency_bi` BEFORE INSERT ON `customer_refunds`
FOR EACH ROW
BEGIN
  DECLARE v_account_currency CHAR(3);
  DECLARE v_source_base DECIMAL(19,4);
  DECLARE v_used_base DECIMAL(25,4);

  IF NOT (NEW.currency <=> (SELECT currency FROM customers WHERE id = NEW.customer_id)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a refund is in its customer''s currency';
  END IF;
  SELECT currency INTO v_account_currency FROM accounts WHERE id = NEW.paid_from_account_id;
  IF v_account_currency IS NOT NULL AND NOT (v_account_currency <=> NEW.currency) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a refund is paid from an account in its currency or the base currency';
  END IF;
  -- In the base currency the rate is 1 and both base values are the amount itself.
  IF NEW.currency IS NULL THEN
    SET NEW.exchange_rate = 1, NEW.base_amount = NEW.amount, NEW.source_base_amount = NEW.amount;
  END IF;
  IF NEW.exchange_rate <= 0 OR NEW.base_amount <= 0 OR NEW.source_base_amount < 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a refund needs a positive rate and base value';
  END IF;
  IF NEW.payment_id IS NOT NULL THEN
    SELECT base_amount INTO v_source_base FROM customer_payments WHERE id = NEW.payment_id;
    SELECT (SELECT COALESCE(SUM(source_base_amount), 0) FROM payment_allocations WHERE payment_id = NEW.payment_id)
         + (SELECT COALESCE(SUM(source_base_amount), 0) FROM customer_refunds
             WHERE payment_id = NEW.payment_id AND status = 'posted') INTO v_used_base;
  ELSE
    SELECT base_total INTO v_source_base FROM credit_notes WHERE id = NEW.credit_note_id;
    SELECT (SELECT COALESCE(SUM(source_base_amount), 0) FROM credit_note_allocations WHERE credit_note_id = NEW.credit_note_id)
         + (SELECT COALESCE(SUM(source_base_amount), 0) FROM customer_refunds
             WHERE credit_note_id = NEW.credit_note_id AND status = 'posted') INTO v_used_base;
  END IF;
  IF v_used_base + NEW.source_base_amount > v_source_base THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a refund cannot use more than the base value left of the credit';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `customer_refunds_currency_bu` BEFORE UPDATE ON `customer_refunds`
FOR EACH ROW
BEGIN
  IF NOT (NEW.currency <=> OLD.currency AND NEW.exchange_rate <=> OLD.exchange_rate
          AND NEW.base_amount <=> OLD.base_amount AND NEW.source_base_amount <=> OLD.source_base_amount) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a refund keeps its currency, rate and base values';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Supplier payments: as customer payments, on the payables side
-- ---------------------------------------------------------------------------
CREATE TRIGGER `supplier_payments_currency_bi` BEFORE INSERT ON `supplier_payments`
FOR EACH ROW
BEGIN
  DECLARE v_account_currency CHAR(3);

  IF NOT (NEW.currency <=> (SELECT currency FROM suppliers WHERE id = NEW.supplier_id)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier payment is in its supplier''s currency';
  END IF;
  SELECT currency INTO v_account_currency FROM accounts WHERE id = NEW.paid_from_account_id;
  IF v_account_currency IS NOT NULL AND NOT (v_account_currency <=> NEW.currency) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier is paid from an account in their currency or the base currency';
  END IF;
  -- In the base currency the rate is 1 and the base value is the amount itself.
  IF NEW.currency IS NULL THEN
    SET NEW.exchange_rate = 1, NEW.base_amount = NEW.amount;
  END IF;
  IF NEW.exchange_rate <= 0 OR NEW.base_amount <= 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a payment needs a positive rate and base value';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_payments_currency_bu` BEFORE UPDATE ON `supplier_payments`
FOR EACH ROW
BEGIN
  IF NOT (NEW.currency <=> OLD.currency AND NEW.exchange_rate <=> OLD.exchange_rate AND NEW.base_amount <=> OLD.base_amount) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a payment keeps its currency, rate and base value';
  END IF;
END;
--> statement-breakpoint

-- The base value of an allocation is the bill's booked value it settles.
CREATE TRIGGER `supplier_payment_allocations_base_bi` BEFORE INSERT ON `supplier_payment_allocations`
FOR EACH ROW
BEGIN
  IF NEW.base_amount < 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocation base values cannot be negative';
  END IF;
  -- In the base currency the base value is the amount itself.
  IF (SELECT currency FROM supplier_payments WHERE id = NEW.payment_id) IS NULL THEN
    SET NEW.base_amount = NEW.amount;
  END IF;
  IF (SELECT COALESCE(SUM(a.base_amount), 0) FROM supplier_payment_allocations a
        JOIN supplier_payments p ON p.id = a.payment_id
       WHERE a.bill_id = NEW.bill_id AND p.status = 'posted')
     + NEW.base_amount > (SELECT base_total FROM bills WHERE id = NEW.bill_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payments cannot settle more than the bill''s base value';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Revaluations: dated after the last one, immutable, voided only as the
-- latest and only once their entries are reversed
-- ---------------------------------------------------------------------------
CREATE TRIGGER `fx_revaluations_bi` BEFORE INSERT ON `fx_revaluations`
FOR EACH ROW
BEGIN
  IF NEW.status <> 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a revaluation is recorded as posted';
  END IF;
  IF EXISTS (SELECT 1 FROM fx_revaluations
              WHERE company_id = NEW.company_id AND status = 'posted' AND revaluation_date >= NEW.revaluation_date) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a revaluation must be dated after the last one';
  END IF;
  IF NEW.open_items_entry_id IS NULL AND NEW.bank_entry_id IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a revaluation needs at least one journal entry';
  END IF;
  IF (NEW.open_items_entry_id IS NULL) <> (NEW.unwind_entry_id IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a receivables and payables revaluation has its undo entry';
  END IF;
  IF (SELECT COUNT(*) FROM journal_entries
       WHERE id IN (NEW.open_items_entry_id, NEW.unwind_entry_id, NEW.bank_entry_id)
         AND company_id = NEW.company_id AND status = 'posted')
     <> (NEW.open_items_entry_id IS NOT NULL) + (NEW.unwind_entry_id IS NOT NULL) + (NEW.bank_entry_id IS NOT NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a revaluation''s entries must be posted entries of the same company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `fx_revaluations_bu` BEFORE UPDATE ON `fx_revaluations`
FOR EACH ROW
BEGIN
  IF OLD.status = 'void' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: void revaluations are immutable';
  END IF;
  IF NEW.status <> 'void'
     OR NOT (NEW.company_id <=> OLD.company_id AND NEW.revaluation_number <=> OLD.revaluation_number
             AND NEW.revaluation_date <=> OLD.revaluation_date AND NEW.notes <=> OLD.notes
             AND NEW.open_items_entry_id <=> OLD.open_items_entry_id AND NEW.unwind_entry_id <=> OLD.unwind_entry_id
             AND NEW.bank_entry_id <=> OLD.bank_entry_id AND NEW.created_by <=> OLD.created_by) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posted revaluations are immutable; void the revaluation instead';
  END IF;
  IF EXISTS (SELECT 1 FROM fx_revaluations
              WHERE company_id = OLD.company_id AND status = 'posted' AND revaluation_date > OLD.revaluation_date) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only the latest revaluation can be voided';
  END IF;
  IF (OLD.open_items_entry_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM journal_entries WHERE reversal_of_id = OLD.open_items_entry_id AND status = 'posted'))
     OR (OLD.unwind_entry_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM journal_entries WHERE reversal_of_id = OLD.unwind_entry_id AND status = 'posted'))
     OR (OLD.bank_entry_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM journal_entries WHERE reversal_of_id = OLD.bank_entry_id AND status = 'posted')) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a revaluation is voided by reversing each of its entries';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `fx_revaluations_bd` BEFORE DELETE ON `fx_revaluations`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: revaluations cannot be deleted; void the revaluation instead';
END;
--> statement-breakpoint

CREATE TRIGGER `fx_revaluation_lines_bi` BEFORE INSERT ON `fx_revaluation_lines`
FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM fx_revaluations
                  WHERE id = NEW.revaluation_id AND company_id = NEW.company_id AND status = 'posted') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: revaluation lines belong to a posted revaluation of the same company';
  END IF;
  IF NEW.adjustment <> NEW.base_after - NEW.base_before THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a revaluation adjustment is the new base value minus the old';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `fx_revaluation_lines_bu` BEFORE UPDATE ON `fx_revaluation_lines`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: revaluation lines are immutable';
END;
--> statement-breakpoint

CREATE TRIGGER `fx_revaluation_lines_bd` BEFORE DELETE ON `fx_revaluation_lines`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: revaluation lines are immutable';
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Banking in the bank account's own currency: a line of a foreign account
-- counts with its foreign amount, and a revaluation line (no money moved,
-- foreign amount zero) is never cleared or matched.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `bank_reconciliation_lines_fx_bi` BEFORE INSERT ON `bank_reconciliation_lines`
FOR EACH ROW
BEGIN
  IF EXISTS (SELECT 1 FROM journal_lines WHERE id = NEW.journal_line_id AND currency IS NOT NULL AND foreign_amount = 0) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a revaluation line moves no money and cannot be cleared';
  END IF;
END;
--> statement-breakpoint

DROP TRIGGER IF EXISTS `bank_reconciliations_bu`;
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
    -- In the account's own currency: the foreign amount of a foreign account's lines.
    SELECT COALESCE(SUM(CASE WHEN l.currency IS NULL THEN l.debit - l.credit
                             WHEN l.debit > 0 THEN l.foreign_amount
                             ELSE -l.foreign_amount END), 0) INTO v_cleared
      FROM bank_reconciliation_lines r
      JOIN journal_lines l ON l.id = r.journal_line_id
     WHERE r.reconciliation_id = OLD.id;
    IF NEW.opening_balance + v_cleared <> NEW.closing_balance THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the cleared balance does not equal the statement closing balance';
    END IF;
  END IF;
END;
--> statement-breakpoint

DROP TRIGGER IF EXISTS `bank_statement_lines_bu`;
--> statement-breakpoint

CREATE TRIGGER `bank_statement_lines_bu` BEFORE UPDATE ON `bank_statement_lines`
FOR EACH ROW
BEGIN
  DECLARE v_ledger_account BIGINT UNSIGNED;
  DECLARE v_line_account BIGINT UNSIGNED;
  DECLARE v_amount DECIMAL(19,4);
  DECLARE v_line_currency CHAR(3);
  DECLARE v_foreign DECIMAL(19,4);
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
      -- The line's amount in the account's own currency, signed like the statement row.
      SELECT l.account_id, l.currency, l.foreign_amount,
             CASE WHEN l.currency IS NULL THEN l.debit - l.credit
                  WHEN l.debit > 0 THEN l.foreign_amount
                  ELSE -l.foreign_amount END,
             e.company_id, e.status
        INTO v_line_account, v_line_currency, v_foreign, v_amount, v_entry_company, v_entry_status
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id
       WHERE l.id = NEW.journal_line_id;
      IF v_entry_company IS NULL OR v_entry_company <> NEW.company_id OR v_entry_status <> 'posted'
         OR v_line_account <> v_ledger_account THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a statement row matches a posted line on its own bank account';
      END IF;
      IF v_line_currency IS NOT NULL AND v_foreign = 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a revaluation line moves no money and cannot be matched';
      END IF;
      IF v_amount <> NEW.amount THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the matched line must have the same amount and direction as the statement row';
      END IF;
    END IF;
  END IF;
END;
