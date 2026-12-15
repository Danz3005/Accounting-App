-- File storage (see src/lib/files). These triggers duplicate the rules the
-- service enforces, so even raw SQL or a bug can't break them:
--   * a file is attached to an existing record of its own company;
--   * a new file starts pending, and its details never change afterwards;
--   * status only moves pending -> ready -> deleted (or pending -> deleted),
--     and a deleted file stays deleted;
--   * a ready file on a posted journal entry or an issued / posted invoice,
--     credit note or bill can't be removed: it is evidence;
--   * rows are never deleted: removing a file marks it deleted.

-- ---------------------------------------------------------------------------
-- A new file: attached to an existing record of its own company, and pending.
-- ---------------------------------------------------------------------------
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
  END;
  IF NOT (v_company <=> NEW.company_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a file is attached to a record of the same company';
  END IF;
  IF NEW.status <> 'pending' OR NEW.deleted_by IS NOT NULL OR NEW.deleted_at IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a new file starts pending';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Changing a file: only its status (and who removed it, and when) may change.
-- A record is locked once posted or issued; customers and suppliers never
-- are, and neither is a record that no longer exists (a deleted draft).
-- ---------------------------------------------------------------------------
CREATE TRIGGER `files_bu` BEFORE UPDATE ON `files`
FOR EACH ROW
BEGIN
  DECLARE v_locked TINYINT DEFAULT 0;
  IF NOT (NEW.company_id <=> OLD.company_id AND NEW.entity_type <=> OLD.entity_type AND NEW.entity_id <=> OLD.entity_id
          AND NEW.storage_key <=> OLD.storage_key AND NEW.file_name <=> OLD.file_name AND NEW.file_size <=> OLD.file_size
          AND NEW.mime_type <=> OLD.mime_type AND NEW.uploaded_by <=> OLD.uploaded_by AND NEW.created_at <=> OLD.created_at) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a file''s details are fixed; upload a new file instead';
  END IF;
  IF OLD.status = 'deleted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a removed file stays removed';
  END IF;
  IF OLD.status = 'ready' AND NEW.status = 'pending' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an uploaded file can''t go back to pending';
  END IF;
  IF NEW.status = 'deleted' AND NEW.deleted_at IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a removed file records when it was removed';
  END IF;
  IF NEW.status <> 'deleted' AND (NEW.deleted_at IS NOT NULL OR NEW.deleted_by IS NOT NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only a removed file has deleted_by and deleted_at';
  END IF;
  IF OLD.status = 'ready' AND NEW.status = 'deleted' THEN
    SET v_locked = CASE OLD.entity_type
      WHEN 'journal_entry' THEN COALESCE((SELECT status = 'posted' FROM journal_entries WHERE id = OLD.entity_id), 0)
      WHEN 'invoice' THEN COALESCE((SELECT status <> 'draft' FROM invoices WHERE id = OLD.entity_id), 0)
      WHEN 'credit_note' THEN COALESCE((SELECT status <> 'draft' FROM credit_notes WHERE id = OLD.entity_id), 0)
      WHEN 'bill' THEN COALESCE((SELECT status <> 'draft' FROM bills WHERE id = OLD.entity_id), 0)
      ELSE 0
    END;
  END IF;
  IF v_locked THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: files on a posted or issued record can''t be removed';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Rows are never deleted.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `files_bd` BEFORE DELETE ON `files`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: files are never deleted; remove them through the app, which marks them deleted';
END;
