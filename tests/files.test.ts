import { describe, expect, it, vi } from "vitest";

// Pretend storage: no Garage needed. "stored" plays the role of the bucket
// (key -> bytes); a key in "failDelete" makes deleting it fail, like storage being down.
const mocks = vi.hoisted(() => ({ stored: new Map<string, Uint8Array>(), failDelete: new Set<string>() }));
vi.mock("@/lib/files/storage", () => ({
  createUploadUrl: async (key: string) => `http://storage.test/${key}`,
  createDownloadUrl: async (key: string, _name: string, viewAs: string | null = null) =>
    `http://storage.test/${key}?${viewAs ? `view=${viewAs}` : "download"}`,
  getStoredFileSize: async (key: string) => mocks.stored.get(key)?.length ?? null,
  readStoredFileStart: async (key: string, length = 1024) => mocks.stored.get(key)?.slice(0, length) ?? null,
  deleteStoredFile: async (key: string) => {
    if (mocks.failDelete.has(key)) throw new Error("storage is not reachable");
    mocks.stored.delete(key);
  },
}));

import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getPool } from "@/db";
import { auditLog, files, journalEntries } from "@/db/schema";
import { registerUser } from "@/lib/auth/users";
import {
  attachmentsFor,
  clearAbandonedUploads,
  confirmUpload,
  getDownloadUrl,
  listFiles,
  removeFile,
  saveFileRecord,
} from "@/lib/files";
import { fileStorageAvailable } from "@/lib/files/config";
import { createCustomer } from "@/lib/invoicing";
import { createEntry, postEntry } from "@/lib/ledger";
import { runAs } from "@/lib/ledger/audit";
import { proxy } from "@/proxy";
import { db, freshCompany } from "./helpers";

const pdf = { fileName: "receipt.pdf", fileSize: 2048, mimeType: "application/pdf" };

/** Bytes that really are a PDF (they start with the PDF header), `size` long. */
function pdfBytes(size = pdf.fileSize): Uint8Array {
  const bytes = new Uint8Array(size).fill(0x20);
  bytes.set(new TextEncoder().encode("%PDF-1.7\n"));
  return bytes;
}

/** Starts an upload, "puts" the file in storage and confirms it. */
async function uploadReady(companyId: number, entityType: string, entityId: number) {
  const { id, storageKey } = await saveFileRecord(db, companyId, { entityType, entityId, ...pdf });
  mocks.stored.set(storageKey, pdfBytes());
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

    mocks.stored.set(storageKey, pdfBytes());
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
    mocks.stored.set(abandoned.storageKey, pdfBytes());
    const neverSent = await start(); // nothing arrived at all
    const kept = await uploadReady(companyId, "customer", customer.id);

    // Started just now, so not older than an hour: nothing to clear yet.
    expect((await clearAbandonedUploads(db, companyId, new Date(Date.now() - 60 * 60 * 1000))).cleared).toEqual([]);

    const later = new Date(Date.now() + 60 * 1000); // as if the cleanup ran a while later
    expect(await clearAbandonedUploads(db, companyId, later)).toEqual({ cleared: [abandoned.id, neverSent.id], failed: [] });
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
    expect((await clearAbandonedUploads(db, companyId, later)).cleared).toEqual([]);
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

describe("company documents", () => {
  it("are uploaded to the company itself, listed, downloaded and removed", async () => {
    const { companyId } = await freshCompany();
    const fileId = await uploadReady(companyId, "company", companyId);

    const shown = await attachmentsFor(db, companyId, "company", companyId);
    expect(shown?.locked).toBe(false);
    expect(shown?.files.map((f) => f.id)).toEqual([fileId]);
    expect(await getDownloadUrl(db, companyId, fileId)).toContain("?download");

    await removeFile(db, companyId, fileId);
    expect((await attachmentsFor(db, companyId, "company", companyId))?.files).toEqual([]);
  });

  it("belong to one company only", async () => {
    const mine = await freshCompany();
    const other = await freshCompany();
    await expect(saveFileRecord(db, mine.companyId, { entityType: "company", entityId: other.companyId, ...pdf })).rejects.toThrow(
      "doesn't exist in these books",
    );
    expect(await attachmentsFor(db, mine.companyId, "company", other.companyId)).toBeNull();
    await uploadReady(other.companyId, "company", other.companyId);
    expect((await attachmentsFor(db, mine.companyId, "company", mine.companyId))?.files).toEqual([]);

    // The trigger refuses it too, for raw SQL.
    await expect(
      getPool().query(
        "INSERT INTO files (company_id, file_name, file_size, mime_type, storage_key, entity_type, entity_id) VALUES (?, 'x.pdf', 1, 'application/pdf', ?, 'company', ?)",
        [mine.companyId, `companies/${mine.companyId}/raw-company`, other.companyId],
      ),
    ).rejects.toThrow(/same company/);
  });
});

describe("the Attachments panel", () => {
  it("lists a record's files with who uploaded them, and says when they are locked", async () => {
    const { companyId, cash, rent } = await freshCompany();
    const user = await registerUser(db, { name: "Bookkeeper Bea", email: `bea-${randomUUID()}@example.test`, password: "a long test password" });
    const entry = (post: boolean) =>
      createEntry(
        db,
        companyId,
        { date: "2026-02-03", description: "Office rent", lines: [{ accountId: rent, debit: "500" }, { accountId: cash, credit: "500" }] },
        { post },
      );

    const draft = await entry(false);
    const fileId = await runAs({ userId: user.id, email: user.email }, () => uploadReady(companyId, "journal_entry", draft.id));
    const shown = await attachmentsFor(db, companyId, "journal_entry", draft.id);
    expect(shown?.locked).toBe(false);
    expect(shown?.files.map((f) => [f.id, f.fileName, f.uploadedByName])).toEqual([[fileId, "receipt.pdf", "Bookkeeper Bea"]]);

    const posted = await entry(true);
    expect((await attachmentsFor(db, companyId, "journal_entry", posted.id))?.locked).toBe(true);
    expect((await attachmentsFor(db, companyId, "journal_entry", posted.id))?.files).toEqual([]);
  });

  it("shows nothing for a record of another company", async () => {
    const mine = await freshCompany();
    const other = await freshCompany();
    const theirCustomer = await createCustomer(db, other.companyId, { name: "Not yours" });
    expect(await attachmentsFor(db, mine.companyId, "customer", theirCustomer.id)).toBeNull();
  });

  it("knows whether file storage is set up", () => {
    const names = ["S3_ENDPOINT", "S3_REGION", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"];
    const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
    try {
      for (const n of names) process.env[n] = "set";
      expect(fileStorageAvailable()).toBe(true);
      process.env.S3_SECRET_ACCESS_KEY = " ";
      expect(fileStorageAvailable()).toBe(false);
      delete process.env.S3_BUCKET;
      expect(fileStorageAvailable()).toBe(false);
    } finally {
      for (const n of names) {
        if (saved[n] === undefined) delete process.env[n];
        else process.env[n] = saved[n];
      }
    }
  });
});

describe("file contents", () => {
  it("refuses bytes that aren't the announced type", async () => {
    const { companyId } = await freshCompany();
    const customer = await createCustomer(db, companyId, { name: "Acme" });
    const start = (mimeType: string, fileSize: number) =>
      saveFileRecord(db, companyId, { entityType: "customer", entityId: customer.id, fileName: "x", fileSize, mimeType });

    // A program renamed to .pdf: right size, wrong contents.
    const fake = await start("application/pdf", 64);
    mocks.stored.set(fake.storageKey, new Uint8Array(64).fill(0x4d));
    await expect(confirmUpload(db, companyId, fake.id)).rejects.toThrow("contents don't match its type");
    expect(await listFiles(db, companyId, "customer", customer.id)).toEqual([]);

    // Real PNG and JPEG headers pass, and so does a PDF whose header comes a little later.
    const png = await start("image/png", 16);
    mocks.stored.set(png.storageKey, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]));
    const jpeg = await start("image/jpeg", 8);
    mocks.stored.set(jpeg.storageKey, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]));
    const late = await start("application/pdf", 64);
    const lateBytes = new Uint8Array(64).fill(0x0a);
    lateBytes.set(new TextEncoder().encode("%PDF-1.4"), 20);
    mocks.stored.set(late.storageKey, lateBytes);
    for (const f of [png, jpeg, late]) expect((await confirmUpload(db, companyId, f.id)).status).toBe("ready");

    // A JPEG announced as a PNG is refused too.
    const swapped = await start("image/png", 8);
    mocks.stored.set(swapped.storageKey, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]));
    await expect(confirmUpload(db, companyId, swapped.id)).rejects.toThrow("contents don't match its type");
  });
});

describe("CSV documents", () => {
  it("are kept on the Documents page only, must be text, and can be viewed in the page", async () => {
    const { companyId } = await freshCompany();
    const customer = await createCustomer(db, companyId, { name: "Acme" });
    const csv = (entityType: string, entityId: number, fileSize: number) =>
      saveFileRecord(db, companyId, { entityType, entityId, fileName: "bank.csv", fileSize, mimeType: "text/csv" });

    await expect(csv("customer", customer.id, 10)).rejects.toThrow("only be kept on the Documents page");

    const text = new TextEncoder().encode("Date;Amount\r\n01/02/2026;12,50\r\nCafé;\t\n");
    const good = await csv("company", companyId, text.length);
    mocks.stored.set(good.storageKey, text);
    expect((await confirmUpload(db, companyId, good.id)).status).toBe("ready");
    expect(await getDownloadUrl(db, companyId, good.id)).toContain("?download");
    expect(await getDownloadUrl(db, companyId, good.id, { view: true })).toContain("?view=text/csv");

    // A program or a spreadsheet renamed to .csv has control bytes in its first bytes.
    for (const bytes of [new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03]), new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14])]) {
      const fake = await csv("company", companyId, bytes.length);
      mocks.stored.set(fake.storageKey, bytes);
      await expect(confirmUpload(db, companyId, fake.id)).rejects.toThrow("contents don't match its type");
    }
  });
});

describe("files under load and in races", () => {
  it("keeps 30 uploads started at once apart", async () => {
    const { companyId } = await freshCompany();
    const customer = await createCustomer(db, companyId, { name: "Acme" });
    const ids = await Promise.all(Array.from({ length: 30 }, () => uploadReady(companyId, "customer", customer.id)));
    expect(new Set(ids).size).toBe(30);
    const rows = await db.select().from(files).where(inArray(files.id, ids));
    expect(new Set(rows.map((r) => r.storageKey)).size).toBe(30);
    expect(rows.every((r) => r.status === "ready")).toBe(true);
    expect((await listFiles(db, companyId, "customer", customer.id)).length).toBe(30);
  });

  it("removes a file once when two removals race", async () => {
    const { companyId } = await freshCompany();
    const customer = await createCustomer(db, companyId, { name: "Acme" });
    const id = await uploadReady(companyId, "customer", customer.id);
    const results = await Promise.allSettled([removeFile(db, companyId, id), removeFile(db, companyId, id)]);
    expect(results.filter((r) => r.status === "fulfilled").length).toBe(1);
    const audit = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.companyId, companyId), eq(auditLog.entityId, id), eq(auditLog.action, "remove")));
    expect(audit.length).toBe(1);
  });

  it("never removes a file after its journal entry is posted, however the two race", async () => {
    const { companyId, cash, rent } = await freshCompany();
    for (let round = 0; round < 8; round++) {
      const draft = await createEntry(db, companyId, {
        date: "2026-02-03",
        description: `Race ${round}`,
        lines: [{ accountId: rent, debit: "10" }, { accountId: cash, credit: "10" }],
      });
      const fileId = await uploadReady(companyId, "journal_entry", draft.id);
      // Post the entry and remove its file at the same moment.
      const [, removal] = await Promise.allSettled([postEntry(db, companyId, draft.id), removeFile(db, companyId, fileId)]);
      const [file] = await db.select().from(files).where(eq(files.id, fileId));
      const [entry] = await db.select().from(journalEntries).where(eq(journalEntries.id, draft.id));
      expect(entry.status).toBe("posted");
      if (removal.status === "fulfilled") {
        // The removal won: it finished before the posting started.
        expect(file.status).toBe("deleted");
        expect(file.deletedAt!.getTime()).toBeLessThanOrEqual(entry.postedAt!.getTime());
      } else {
        // The posting won: the file stays as evidence.
        expect(String(removal.reason)).toContain("can't be removed");
        expect(file.status).toBe("ready");
      }
    }
  });

  it("never leaves a cleared file ready when confirming and the cleanup race", async () => {
    const { companyId } = await freshCompany();
    const customer = await createCustomer(db, companyId, { name: "Acme" });
    const later = new Date(Date.now() + 60 * 1000);
    for (let round = 0; round < 8; round++) {
      const started = await saveFileRecord(db, companyId, { entityType: "customer", entityId: customer.id, ...pdf });
      mocks.stored.set(started.storageKey, pdfBytes());
      await Promise.allSettled([confirmUpload(db, companyId, started.id), clearAbandonedUploads(db, companyId, later)]);
      const [file] = await db.select().from(files).where(eq(files.id, started.id));
      // Either the confirm won (ready, bytes kept) or the cleanup won (deleted, bytes gone).
      if (file.status === "ready") expect(mocks.stored.has(started.storageKey)).toBe(true);
      else {
        expect(file.status).toBe("deleted");
        expect(mocks.stored.has(started.storageKey)).toBe(false);
      }
    }
  });

  it("keeps a file pending, and the others cleared, when storage fails during the cleanup", async () => {
    const { companyId } = await freshCompany();
    const customer = await createCustomer(db, companyId, { name: "Acme" });
    const start = () => saveFileRecord(db, companyId, { entityType: "customer", entityId: customer.id, ...pdf });
    const stuck = await start();
    const fine = await start();
    mocks.stored.set(stuck.storageKey, pdfBytes());
    mocks.failDelete.add(stuck.storageKey);

    const later = new Date(Date.now() + 60 * 1000);
    const first = await clearAbandonedUploads(db, companyId, later);
    expect(first.cleared).toEqual([fine.id]);
    expect(first.failed).toEqual([{ id: stuck.id, message: "storage is not reachable" }]);
    const [row] = await db.select().from(files).where(eq(files.id, stuck.id));
    expect(row.status).toBe("pending"); // rolled back: no deleted row with bytes left behind

    // Storage is back: the next run clears it.
    mocks.failDelete.delete(stuck.storageKey);
    expect(await clearAbandonedUploads(db, companyId, later)).toEqual({ cleared: [stuck.id], failed: [] });
    expect(mocks.stored.has(stuck.storageKey)).toBe(false);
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
