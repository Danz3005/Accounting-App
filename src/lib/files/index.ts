// File storage: the rules for attachments. Routes in src/app/api/files call
// these functions; storage.ts talks to Garage / S3.

import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, lt } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/db";
import {
  bills,
  creditNotes,
  customers,
  files,
  FILE_ENTITY_TYPES,
  invoices,
  journalEntries,
  suppliers,
  users,
  type FileEntityType,
} from "@/db/schema";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { createDownloadUrl, createUploadUrl, deleteStoredFile, getStoredFileSize, readStoredFileStart } from "./storage";

const ALLOWED_TYPES = ["application/pdf", "image/png", "image/jpeg", "text/csv"];
const TYPE_MESSAGE = "Only PDF, PNG or JPEG files (or CSV on the Documents page) can be uploaded.";
const MAX_SIZE = 10 * 1024 * 1024; // 10 MB

const fileInput = z.object({
  entityType: z.enum(FILE_ENTITY_TYPES, { error: "Choose what the file is attached to." }),
  entityId: z
    .number({ error: "Choose what the file is attached to." })
    .int("Choose what the file is attached to.")
    .positive("Choose what the file is attached to."),
  fileName: z
    .string({ error: "The file needs a name." })
    .trim()
    .min(1, "The file needs a name.")
    .max(255, "The file name is too long."),
  fileSize: z
    .number({ error: "The file size must be a number of bytes." })
    .int("The file size must be a number of bytes.")
    .positive("The file is empty.")
    .max(MAX_SIZE, "Files can be 10MB at most."),
  mimeType: z
    .string({ error: TYPE_MESSAGE })
    .refine((t) => ALLOWED_TYPES.includes(t), TYPE_MESSAGE),
});

/**
 * Whether the stored bytes really are the announced type, judged by how
 * each format starts: PNG and JPEG by their fixed first bytes, PDF by its
 * "%PDF-" header (PDF readers accept it anywhere in the first 1024 bytes).
 * CSV has no header of its own, so it must be text: no control bytes other
 * than tab, line ends, form feed and the old end-of-file mark (which every
 * program, image or archive has in its first bytes).
 */
function contentMatchesType(start: Uint8Array, mimeType: string): boolean {
  const begins = (...bytes: number[]) => bytes.every((b, i) => start[i] === b);
  switch (mimeType) {
    case "image/png":
      return begins(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case "image/jpeg":
      return begins(0xff, 0xd8, 0xff);
    case "application/pdf":
      return Buffer.from(start).includes("%PDF-");
    case "text/csv":
      return start.length > 0 && start.every((b) => b >= 0x20 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x1a);
    default:
      return false;
  }
}

/** The record a file is attached to: null if it isn't in this company; locked once posted or issued. */
async function findRecord(
  db: Executor,
  companyId: number,
  type: FileEntityType,
  id: number,
): Promise<{ locked: boolean } | null> {
  switch (type) {
    case "journal_entry": {
      const [r] = await db
        .select({ status: journalEntries.status })
        .from(journalEntries)
        .where(and(eq(journalEntries.id, id), eq(journalEntries.companyId, companyId)));
      return r ? { locked: r.status === "posted" } : null;
    }
    case "invoice": {
      const [r] = await db
        .select({ status: invoices.status })
        .from(invoices)
        .where(and(eq(invoices.id, id), eq(invoices.companyId, companyId)));
      return r ? { locked: r.status !== "draft" } : null;
    }
    case "credit_note": {
      const [r] = await db
        .select({ status: creditNotes.status })
        .from(creditNotes)
        .where(and(eq(creditNotes.id, id), eq(creditNotes.companyId, companyId)));
      return r ? { locked: r.status !== "draft" } : null;
    }
    case "bill": {
      const [r] = await db
        .select({ status: bills.status })
        .from(bills)
        .where(and(eq(bills.id, id), eq(bills.companyId, companyId)));
      return r ? { locked: r.status !== "draft" } : null;
    }
    case "customer": {
      const [r] = await db
        .select({ id: customers.id })
        .from(customers)
        .where(and(eq(customers.id, id), eq(customers.companyId, companyId)));
      return r ? { locked: false } : null;
    }
    case "supplier": {
      const [r] = await db
        .select({ id: suppliers.id })
        .from(suppliers)
        .where(and(eq(suppliers.id, id), eq(suppliers.companyId, companyId)));
      return r ? { locked: false } : null;
    }
    case "company":
      // The company's own documents: only its own id, and never locked.
      return id === companyId ? { locked: false } : null;
  }
}

export async function saveFileRecord(
  db: Executor,
  companyId: number,
  input: { entityType: string; entityId: number; fileName: string; fileSize: number; mimeType: string },
) {
  const result = fileInput.safeParse(input);
  if (!result.success) {
    throw new LedgerError("VALIDATION", result.error.issues[0].message);
  }
  const data = result.data;
  if (data.mimeType === "text/csv" && data.entityType !== "company") {
    throw new LedgerError("VALIDATION", "CSV files can only be kept on the Documents page.");
  }

  const record = await findRecord(db, companyId, data.entityType, data.entityId);
  if (!record) throw new LedgerError("NOT_FOUND", "That record doesn't exist in these books.");

  const storageKey = `companies/${companyId}/${randomUUID()}`;

  const id = await runTx(db, async (tx) => {
    const [{ id }] = await tx
      .insert(files)
      .values({
        companyId: companyId,
        uploadedBy: currentActor()?.userId ?? null,
        entityType: data.entityType,
        entityId: data.entityId,
        fileName: data.fileName,
        fileSize: data.fileSize,
        mimeType: data.mimeType,
        storageKey: storageKey,
      })
      .$returningId();
    await writeAudit(tx, {
      companyId,
      entityType: "file",
      entityId: id,
      action: "upload_start",
      details: { fileName: data.fileName, attachedTo: data.entityType, attachedToId: data.entityId },
    });
    return id;
  });

  const uploadUrl = await createUploadUrl(storageKey, data.mimeType, data.fileSize);

  return { id, storageKey, uploadUrl };
}

export async function confirmUpload(db: Executor, companyId: number, fileId: number) {
  const [file] = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.companyId, companyId)));

  if (!file || file.status === "deleted") throw new LedgerError("NOT_FOUND", "File not found.");
  if (file.status === "ready") return file;

  const storedSize = await getStoredFileSize(file.storageKey);
  if (storedSize === null) {
    throw new LedgerError("VALIDATION", "The file hasn't been uploaded yet.");
  }
  if (storedSize !== file.fileSize) {
    throw new LedgerError("VALIDATION", "The uploaded file is not the size that was announced.");
  }
  // The type was announced by the browser; check the bytes really are that type.
  const start = await readStoredFileStart(file.storageKey);
  if (start === null) throw new LedgerError("VALIDATION", "The file hasn't been uploaded yet.");
  if (!contentMatchesType(start, file.mimeType)) {
    throw new LedgerError("VALIDATION", "The file's contents don't match its type. Only real PDF, PNG, JPEG or CSV files can be uploaded.");
  }

  await runTx(db, async (tx) => {
    // Only a pending file becomes ready: if it was removed or cleared meanwhile, nothing changes.
    const res = await tx
      .update(files)
      .set({ status: "ready" })
      .where(and(eq(files.id, fileId), eq(files.status, "pending")));
    if (res[0].affectedRows === 0) throw new LedgerError("NOT_FOUND", "File not found.");
    await writeAudit(tx, {
      companyId,
      entityType: "file",
      entityId: fileId,
      action: "upload",
      details: { fileName: file.fileName },
    });
  });
  return { ...file, status: "ready" as const };
}

/** The uploaded (ready) files on one record, oldest first. */
export async function listFiles(db: Executor, companyId: number, entityType: FileEntityType, entityId: number) {
  return db
    .select({
      id: files.id,
      fileName: files.fileName,
      fileSize: files.fileSize,
      mimeType: files.mimeType,
      uploadedBy: files.uploadedBy,
      createdAt: files.createdAt,
    })
    .from(files)
    .where(
      and(
        eq(files.companyId, companyId),
        eq(files.entityType, entityType),
        eq(files.entityId, entityId),
        eq(files.status, "ready"),
      ),
    )
    .orderBy(asc(files.createdAt), asc(files.id));
}

/**
 * What a record's Attachments panel shows: its files with who uploaded them,
 * and whether they are locked (the record is posted or issued, so removal is
 * refused). Null when the record isn't in this company.
 */
export async function attachmentsFor(db: Executor, companyId: number, entityType: FileEntityType, entityId: number) {
  const record = await findRecord(db, companyId, entityType, entityId);
  if (!record) return null;
  const rows = await listFiles(db, companyId, entityType, entityId);
  const ids = [...new Set(rows.map((r) => r.uploadedBy).filter((v): v is number => v !== null))];
  const people = ids.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)) : [];
  return {
    locked: record.locked,
    files: rows.map((r) => ({ ...r, uploadedByName: people.find((p) => p.id === r.uploadedBy)?.name ?? null })),
  };
}

/** A 5-minute link to a ready file: a download, or (view) shown in the page, as the Documents viewer does. */
export async function getDownloadUrl(db: Executor, companyId: number, fileId: number, opts: { view?: boolean } = {}) {
  const [file] = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.companyId, companyId)));

  if (!file || file.status !== "ready") {
    throw new LedgerError("NOT_FOUND", "File not found.");
  }

  return createDownloadUrl(file.storageKey, file.fileName, opts.view ? file.mimeType : null);
}

/** Removes a file (soft delete). Files on a posted or issued record stay: they're evidence. */
export async function removeFile(db: Executor, companyId: number, fileId: number) {
  await runTx(db, async (tx) => {
    // Posting and issuing lock the company row too, so a record can't be posted halfway through this check.
    await lockCompany(tx, companyId);

    const [file] = await tx
      .select()
      .from(files)
      .where(and(eq(files.id, fileId), eq(files.companyId, companyId)))
      .for("update");
    if (!file || file.status === "deleted") throw new LedgerError("NOT_FOUND", "File not found.");

    if (file.status === "ready") {
      const record = await findRecord(tx, companyId, file.entityType, file.entityId);
      if (record?.locked) {
        throw new LedgerError("IMMUTABLE", "This file belongs to a posted or issued record and can't be removed.");
      }
    }

    await tx
      .update(files)
      .set({ status: "deleted", deletedBy: currentActor()?.userId ?? null, deletedAt: new Date() })
      .where(eq(files.id, fileId));
    await writeAudit(tx, {
      companyId,
      entityType: "file",
      entityId: fileId,
      action: "remove",
      details: { fileName: file.fileName, attachedTo: file.entityType, attachedToId: file.entityId },
    });
  });
}

/**
 * Clears uploads that were started but never confirmed before `before`: marks
 * them deleted (with an audit row) and deletes any bytes that did reach
 * storage. Upload links last 5 minutes, so anything older than that is
 * abandoned. Run by `npm run files:cleanup`.
 *
 * Each file is cleared in its own transaction with its row locked, and the
 * bytes are deleted before the row is marked: if storage can't be reached,
 * the transaction rolls back, the file stays pending and the next run tries
 * again (no bytes are left behind under a deleted row). A file that fails
 * doesn't stop the others; it is reported in `failed`.
 */
export async function clearAbandonedUploads(
  db: Executor,
  companyId: number,
  before: Date,
): Promise<{ cleared: number[]; failed: { id: number; message: string }[] }> {
  const stale = await db
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.companyId, companyId), eq(files.status, "pending"), lt(files.createdAt, before)))
    .orderBy(asc(files.id));

  const cleared: number[] = [];
  const failed: { id: number; message: string }[] = [];
  for (const { id } of stale) {
    try {
      const done = await runTx(db, async (tx) => {
        const [file] = await tx
          .select()
          .from(files)
          .where(and(eq(files.id, id), eq(files.companyId, companyId)))
          .for("update");
        // Confirmed or removed since the list was read: leave it alone.
        if (!file || file.status !== "pending") return false;
        // While the row is locked, a confirm waits; after this it finds the file deleted.
        await deleteStoredFile(file.storageKey);
        await tx
          .update(files)
          .set({ status: "deleted", deletedBy: currentActor()?.userId ?? null, deletedAt: new Date() })
          .where(eq(files.id, id));
        await writeAudit(tx, {
          companyId,
          entityType: "file",
          entityId: id,
          action: "clear_abandoned",
          details: { fileName: file.fileName, attachedTo: file.entityType, attachedToId: file.entityId },
        });
        return true;
      });
      if (done) cleared.push(id);
    } catch (err) {
      failed.push({ id, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return { cleared, failed };
}
