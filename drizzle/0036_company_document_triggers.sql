-- The company's own documents (the Documents page): files with entity_type
-- 'company', whose entity_id is the company's id. Recreates `files_bi` of
-- 0034 with that case added; everything else it checks is unchanged.
-- `files_bu` needs no change: its CASE leaves 'company' unlocked (ELSE 0),
-- so a company document can always be removed.

DROP TRIGGER IF EXISTS `files_bi`;
--> statement-breakpoint

CREATE TRIGGER `files_bi` BEFORE INSERT ON `files`
FOR EACH ROW
BEGIN
  DECLARE v_company BIGINT UNSIGNED;
  SET v_company = CASE NEW.entity_type
    WHEN 'journal_entry' THEN (SELECT company_id FROM journal_entries WHERE id = NEW.entity_id)
    WHEN 'invoice' THEN (SELECT company_id FROM invoices WHERE id = NEW.entity_id)
    WHEN 'credit_note' THEN (SELECT company_id FROM credit_notes WHERE id = NEW.entity_id)
    WHEN 'bill' THEN (SELECT company_id FROM bills WHERE id = NEW.entity_id)
    WHEN 'customer' THEN (SELECT company_id FROM customers WHERE id = NEW.entity_id)
    WHEN 'supplier' THEN (SELECT company_id FROM suppliers WHERE id = NEW.entity_id)
    WHEN 'company' THEN (SELECT id FROM companies WHERE id = NEW.entity_id)
  END;
  IF NOT (v_company <=> NEW.company_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a file is attached to a record of the same company';
  END IF;
  IF NEW.status <> 'pending' OR NEW.deleted_by IS NOT NULL OR NEW.deleted_at IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a new file starts pending';
  END IF;
END;
