import "server-only";
import type { Executor } from "@/db";
import type { FileEntityType } from "@/db/schema";
import { todayIso } from "@/lib/dates";
import { attachmentsFor as filesOnRecord } from "@/lib/files";
import { fileStorageAvailable } from "@/lib/files/config";

// What the Attachments card on a detail page (and the Documents page) shows.
// The rules (what may be uploaded, when a file may be removed) stay in
// src/lib/files and its API; this only reads, in a shape a client component
// can take.

/** One attached file, ready for the page: plain values only. */
export interface AttachmentRow {
  id: number;
  fileName: string;
  fileSize: number;
  mimeType: string;
  /** The day it was attached (YYYY-MM-DD, server time). */
  addedOn: string;
  addedBy: string | null;
}

/**
 * Whether file storage is configured (the S3_ settings in .env). Without it
 * nothing can be uploaded or downloaded, so the card says so instead of
 * offering a button that can only fail. One definition, in src/lib/files/config.ts.
 */
export function fileStorageReady(): boolean {
  return fileStorageAvailable();
}

/** The uploaded files on one record, oldest first, with who added them. None for a record of another company. */
export async function attachmentsFor(
  db: Executor,
  companyId: number,
  entityType: FileEntityType,
  entityId: number,
): Promise<AttachmentRow[]> {
  const shown = await filesOnRecord(db, companyId, entityType, entityId);
  return (shown?.files ?? []).map((f) => ({
    id: f.id,
    fileName: f.fileName,
    fileSize: f.fileSize,
    mimeType: f.mimeType,
    addedOn: todayIso(f.createdAt),
    addedBy: f.uploadedByName,
  }));
}
