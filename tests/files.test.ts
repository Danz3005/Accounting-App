import { describe, expect, it, vi } from "vitest";

// Pretend storage: no Garage needed. "stored" plays the role of the bucket.
const mocks = vi.hoisted(() => ({ stored: new Map<string, number>() }));
vi.mock("@/lib/files/storage", () => ({
  createUploadUrl: async (key: string) => `http://storage.test/${key}`,
  createDownloadUrl: async (key: string) => `http://storage.test/${key}?download`,
  getStoredFileSize: async (key: string) => mocks.stored.get(key) ?? null,
  deleteStoredFile: async (key: string) => {
    mocks.stored.delete(key);
  },
}));

import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getPool } from "@/db";
import { auditLog, files } from "@/db/schema";
import { clearAbandonedUploads, confirmUpload, getDownloadUrl, listFiles, removeFile, saveFileRecord } from "@/lib/files";
import { createCustomer } from "@/lib/invoicing";
import { createEntry } from "@/lib/ledger";
import { proxy } from "@/proxy";
import { db, freshCompany } from "./helpers";

const pdf = { fileName: "receipt.pdf", fileSize: 2048, mimeType: "application/pdf" };

/** Starts an upload, "puts" the file in storage and confirms it. */
async function uploadReady(companyId: number, entityType: string, entityId: number) {
  const { id, storageKey } = await saveFileRecord(db, companyId, { entityType, entityId, ...pdf });
  mocks.stored.set(storageKey, pdf.fileSize);
  await confirmUpload(db, companyId, id);
  return id;
}

describe("files", () => {
  it("refuses a file type that isn't allowed", async () => {
    const { companyId } = await freshCompany();
    const customer = await createCustomer(db, companyId, { name: "Acme" });
    await expect(
      saveFileRecord(db, companyId, { entityType: "customer", entityId: customer.id, ...pdf, mimeType: "application/x-msdownload" }),
    ).rejects.toThrow("Only PDF, PNG or JPEG");
  });

  it("only attaches to records of the same company", async () => {
    const mine = await freshCompany();
    const other = await freshCompany();
    const theirCustomer = await createCustomer(db, other.companyId, { name: "Not yours" });
    await expect(
      saveFileRecord(db, mine.companyId, { entityType: "customer", entityId: theirCustomer.id, ...pdf }),
    ).rejects.toThrow("doesn't exist in these books");
  });

  it("is ready only once the file is really in storage", async () => {
    const { companyId } = await freshCompany();
    const customer = await createCustomer(db, companyId, { name: "Acme" });
    const { id, storageKey } = await saveFileRecord(db, companyId, { entityType: "customer", entityId: customer.id, ...pdf });

    await expect(confirmUpload(db, companyId, id)).rejects.toThrow("hasn't been uploaded");
    expect(await listFiles(db, companyId, "customer", customer.id)).toEqual([]);

    mocks.stored.set(storageKey, pdf.fileSize);
    expect((await confirmUpload(db, companyId, id)).status).toBe("ready");
    expect((await listFiles(db, companyId, "customer", customer.id)).map((f) => f.id)).toEqual([id]);
  });

  it("removes files on a draft, but keeps files on a posted journal entry", async () => {
    const { companyId, cash, rent } = await freshCompany();
    const entry = (post: boolean) =>
      createEntry(
        db,
        companyId,
        { date: "2026-02-03", description: "Office rent", lines: [{ accountId: rent, debit: "500" }, { accountId: cash, credit: "500" }] },
        { post },
      );

    const draftFile = await uploadReady(companyId, "journal_entry", (await entry(false)).id);
    await removeFile(db, companyId, draftFile);
    await expect(getDownloadUrl(db, companyId, draftFile)).rejects.toThrow("File not found");

    const postedFile = await uploadReady(companyId, "journal_entry", (await entry(true)).id);
    await expect(removeFile(db, companyId, postedFile)).rejects.toThrow("can't be removed");
  });

  it("clears uploads that were started but never confirmed", async () => {
    const { companyId } = await freshCompany();
    const customer = await createCustomer(db, companyId, { name: "Acme" });
    const start = () => saveFileRecord(db, companyId, { entityType: "customer", entityId: customer.id, ...pdf });

    const abandoned = await start(); // the bytes arrived, but nobody confirmed
    mocks.stored.set(abandoned.storageKey, pdf.fileSize);
    const neverSent = await start(); // nothing arrived at all
    const kept = await uploadReady(companyId, "customer", customer.id);

    // Started just now, so not older than an hour: nothing to clear yet.
    expect(await clearAbandonedUploads(db, companyId, new Date(Date.now() - 60 * 60 * 1000))).toEqual([]);

    const later = new Date(Date.now() + 60 * 1000); // as if the cleanup ran a while later
    expect(await clearAbandonedUploads(db, companyId, later)).toEqual([abandoned.id, neverSent.id]);
    expect(mocks.stored.has(abandoned.storageKey)).toBe(false);

    const rows = await db.select().from(files).where(eq(files.companyId, companyId));
    expect(rows.map((r) => [r.id, r.status])).toEqual([
      [abandoned.id, "deleted"],
      [neverSent.id, "deleted"],
      [kept, "ready"],
    ]);
    expect(rows[0].deletedAt).not.toBeNull();
    const audit = await db
      .select({ entityId: auditLog.entityId })
      .from(auditLog)
      .where(and(eq(auditLog.companyId, companyId), eq(auditLog.action, "clear_abandoned")));
    expect(audit.map((a) => a.entityId).sort()).toEqual([abandoned.id, neverSent.id].sort());

    // A cleared upload can't be confirmed afterwards, and a second run finds nothing.
    await expect(confirmUpload(db, companyId, abandoned.id)).rejects.toThrow("File not found");
    expect(await clearAbandonedUploads(db, companyId, later)).toEqual([]);
  });

  it("is protected by the database too (triggers)", async () => {
    const pool = getPool();
    const { companyId, cash, rent } = await freshCompany();
    const other = await freshCompany();
    const theirCustomer = await createCustomer(db, other.companyId, { name: "Not yours" });
    const posted = await createEntry(
      db,
      companyId,
      { date: "2026-02-03", description: "Office rent", lines: [{ accountId: rent, debit: "500" }, { accountId: cash, credit: "500" }] },
      { post: true },
    );
    const fileId = await uploadReady(companyId, "journal_entry", posted.id);
    const fails = (query: string, params: unknown[], pattern: RegExp) =>
      expect(pool.query(query, params)).rejects.toThrow(pattern);

    await fails(
      "INSERT INTO files (company_id, file_name, file_size, mime_type, storage_key, entity_type, entity_id) VALUES (?, 'x.pdf', 1, 'application/pdf', ?, 'customer', ?)",
      [companyId, `companies/${companyId}/raw-1`, theirCustomer.id],
      /same company/,
    );
    await fails(
      "INSERT INTO files (company_id, file_name, file_size, mime_type, storage_key, status, entity_type, entity_id) VALUES (?, 'x.pdf', 1, 'application/pdf', ?, 'ready', 'journal_entry', ?)",
      [companyId, `companies/${companyId}/raw-2`, posted.id],
      /starts pending/,
    );
    await fails("UPDATE files SET entity_id = entity_id + 1 WHERE id = ?", [fileId], /details are fixed/);
    await fails("UPDATE files SET status = 'pending' WHERE id = ?", [fileId], /back to pending/);
    await fails("UPDATE files SET status = 'deleted', deleted_at = NOW(3) WHERE id = ?", [fileId], /posted or issued/);
    await fails("DELETE FROM files WHERE id = ?", [fileId], /never deleted/);

    // On a customer, a ready file can be removed, and then stays removed.
    const customer = await createCustomer(db, companyId, { name: "Acme" });
    const customerFile = await uploadReady(companyId, "customer", customer.id);
    await fails("UPDATE files SET status = 'deleted' WHERE id = ?", [customerFile], /records when/);
    await pool.query("UPDATE files SET status = 'deleted', deleted_at = NOW(3) WHERE id = ?", [customerFile]);
    await fails("UPDATE files SET status = 'ready', deleted_at = NULL WHERE id = ?", [customerFile], /stays removed/);
  });
});

describe("signed-out API calls", () => {
  it("get a JSON 401 instead of the login page", async () => {
    const res = proxy(new NextRequest("http://localhost:3000/api/files?entityType=customer&entityId=1"));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Sign in first." });
  });

  it("pages still go to the login page", () => {
    const res = proxy(new NextRequest("http://localhost:3000/invoices"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost:3000/login?next=%2Finvoices");
  });
});
