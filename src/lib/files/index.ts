// File storage: the rules for attachments. Routes in src/app/api/files call
// these functions; storage.ts talks to Garage / S3.

import { randomUUID } from "node:crypto";
import { and, asc, eq, lt } from "drizzle-orm";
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
  type FileEntityType,
} from "@/db/schema";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { createDownloadUrl, createUploadUrl, deleteStoredFile, getStoredFileSize } from "./storage";

const ALLOWED_TYPES = ["application/pdf", "image/png", "image/jpeg"];
const MAX_SIZE = 10 * 1024 * 1024; // 10 MB

const fileInput = z.object({
  entityType: z.enum(FILE_ENTITY_TYPES, { error: "Choose what the file is attached to." }),
  entityId: z.number().int().positive("Choose what the file is attached to."),
  fileName: z.string().trim().min(1, "The file needs a name.").max(255, "The file name is too long."),
  fileSize: z.number().int().positive("The file is empty.").max(MAX_SIZE, "Files can be 10MB at most."),
  mimeType: z.string().refine((t) => ALLOWED_TYPES.includes(t), "Only PDF, PNG or JPEG files can be uploaded."),
});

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

export async function getDownloadUrl(db: Executor, companyId: number, fileId: number) {
  const [file] = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.companyId, companyId)));

  if (!file || file.status !== "ready") {
    throw new LedgerError("NOT_FOUND", "File not found.");
  }

  return createDownloadUrl(file.storageKey, file.fileName);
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
 * abandoned. Run by `npm run files:cleanup`. Returns the ids it cleared.
 */
export async function clearAbandonedUploads(db: Executor, companyId: number, before: Date): Promise<number[]> {
  const stale = await db
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.companyId, companyId), eq(files.status, "pending"), lt(files.createdAt, before)))
    .orderBy(asc(files.id));

  const cleared: number[] = [];
  for (const { id } of stale) {
    const storageKey = await runTx(db, async (tx) => {
      const [file] = await tx
        .select()
        .from(files)
        .where(and(eq(files.id, id), eq(files.companyId, companyId)))
        .for("update");
      // Confirmed or removed since the list was read: leave it alone.
      if (!file || file.status !== "pending") return null;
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
      return file.storageKey;
    });
    if (storageKey === null) continue;
    // Outside the transaction, like email: storage is not part of the database.
    await deleteStoredFile(storageKey);
    cleared.push(id);
  }
  return cleared;
}
