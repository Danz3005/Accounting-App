import { describe, expect, it, vi } from "vitest";

// Pretend storage: no Garage needed. "stored" plays the role of the bucket.
const mocks = vi.hoisted(() => ({ stored: new Map<string, number>() }));
vi.mock("@/lib/files/storage", () => ({
  createUploadUrl: async (key: string) => `http://storage.test/${key}`,
  createDownloadUrl: async (key: string) => `http://storage.test/${key}?download`,
  getStoredFileSize: async (key: string) => mocks.stored.get(key) ?? null,
}));

import { confirmUpload, getDownloadUrl, listFiles, removeFile, saveFileRecord } from "@/lib/files";
import { createCustomer } from "@/lib/invoicing";
import { createEntry } from "@/lib/ledger";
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
});
