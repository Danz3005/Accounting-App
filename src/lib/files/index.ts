//The Kitchen

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Executor } from "@/db";
import { files } from "@/db/schema";
import { LedgerError } from "@/lib/ledger/errors";
import { and, eq } from "drizzle-orm";
import { createDownloadUrl, createUploadUrl, getStoredFileSize } from "./storage";


const ALLOWED_TYPES = ["application/pdf", "image/png", "image/jpeg"];
const MAX_SIZE = 10 * 1024 * 1024; // 10 MB

//Rule when inputting a file
const fileInput = z.object({
    fileName: z.string().trim().min(1, "The file needs a name.").max(255, "The file name is too long."),
    fileSize: z.number().int().positive("The file is empty.").max(MAX_SIZE, "Files can be 10MB at most."),
    mimeType: z.string().refine((t) => ALLOWED_TYPES.includes(t), "Only PDF, PNG or JPEG files can be uploaded."),   
});

export async function saveFileRecord(
    db: Executor,
    companyId: number, 
    userId: number,
    input: { fileName: string; fileSize: number; mimeType: string },
)   {
    const result = fileInput.safeParse(input);
    if (!result.success) {
        throw new LedgerError("VALIDATION", result.error.issues[0].message);
    }
    const data = result.data;

    const storageKey = `companies/${companyId}/${randomUUID()}`;

    const [{ id }] = await db
        .insert(files)
        .values({
            companyId: companyId,
            uploadedBy: userId,
            fileName: data.fileName,
            fileSize: data.fileSize,
            mimeType: data.mimeType,
            storageKey: storageKey,
        })
        .$returningId();

    const uploadUrl = await createUploadUrl(storageKey, data.mimeType, data.fileSize);

    return { id, storageKey, uploadUrl };
}

export async function confirmUpload(db: Executor, companyId: number, fileId: number) {
  const [file] = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.companyId, companyId)));

  if (!file) throw new LedgerError("NOT_FOUND", "File not found.");
  if (file.status === "ready") return file;

  const storedSize = await getStoredFileSize(file.storageKey);
  if (storedSize === null) {
    throw new LedgerError("VALIDATION", "The file hasn't been uploaded yet.");
  }
  if (storedSize !== file.fileSize) {
    throw new LedgerError("VALIDATION", "The uploaded file is not the size that was announced.");
  }

  await db.update(files).set({ status: "ready" }).where(eq(files.id, fileId));
  return { ...file, status: "ready" as const };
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