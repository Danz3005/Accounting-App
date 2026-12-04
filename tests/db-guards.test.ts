/**
 * The database must protect the ledger even when the application is bypassed.
 * These tests use raw SQL against the triggers and CHECK constraints.
 */
import type { ResultSetHeader } from "mysql2";
import { describe, expect, it } from "vitest";
import { getPool } from "@/db";
import { createEntry } from "@/lib/ledger";
import { db, freshCompany } from "./helpers";

const pool = () => getPool();

async function rawFails(sql: string, params: unknown[], pattern: RegExp) {
  await expect(pool().query(sql, params)).rejects.toThrow(pattern);
}

async function postedEntry() {
  const ctx = await freshCompany();
  const entry = await createEntry(
    db,
    ctx.companyId,
    {
      date: "2026-01-10",
      description: "Posted",
      lines: [
        { accountId: ctx.cash, debit: "100" },
        { accountId: ctx.revenue, credit: "100" },
      ],
    },
    { post: true },
  );
  return { ...ctx, entry };
}

async function rawDraft(companyId: number) {
  const [res] = await pool().query<ResultSetHeader>(
    "INSERT INTO journal_entries (company_id, entry_date, description) VALUES (?, '2026-01-10', 'raw draft')",
    [companyId],
  );
  return res.insertId;
}

describe("database guards", () => {
  it("refuses to insert an entry that is already posted", async () => {
    const { companyId } = await freshCompany();
    await rawFails(
      "INSERT INTO journal_entries (company_id, entry_number, entry_date, description, status, posted_at) VALUES (?, 999, '2026-01-10', 'x', 'posted', NOW())",
      [companyId],
      /must be created as drafts/,
    );
  });

  it("refuses to change or delete a posted entry", async () => {
    const { entry } = await postedEntry();
    await rawFails("UPDATE journal_entries SET description = 'tampered' WHERE id = ?", [entry.id], /immutable/);
    await rawFails("UPDATE journal_entries SET status = 'draft' WHERE id = ?", [entry.id], /immutable/);
    await rawFails("DELETE FROM journal_entries WHERE id = ?", [entry.id], /cannot be deleted/);
  });

  it("refuses to change, add or delete lines of a posted entry", async () => {
    const { entry, cash } = await postedEntry();
    const lineId = entry.lines[0].id;
    await rawFails("UPDATE journal_lines SET debit = 1 WHERE id = ?", [lineId], /immutable/);
    await rawFails("DELETE FROM journal_lines WHERE id = ?", [lineId], /cannot be deleted/);
    await rawFails(
      "INSERT INTO journal_lines (entry_id, line_no, account_id, debit) VALUES (?, 3, ?, 5)",
      [entry.id, cash],
      /posted journal entry/,
    );
  });

  it("refuses to post an unbalanced entry directly", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    const id = await rawDraft(companyId);
    await pool().query(
      "INSERT INTO journal_lines (entry_id, line_no, account_id, debit, credit) VALUES (?, 1, ?, 100, 0), (?, 2, ?, 0, 90)",
      [id, cash, id, revenue],
    );
    await rawFails(
      "UPDATE journal_entries SET status = 'posted', entry_number = 1, posted_at = NOW() WHERE id = ?",
      [id],
      /debits must equal total credits/,
    );
  });

  it("refuses to post into a closed period directly", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    await pool().query("UPDATE fiscal_periods SET status = 'closed' WHERE company_id = ? AND start_date = '2026-01-01'", [
      companyId,
    ]);
    const id = await rawDraft(companyId);
    await pool().query(
      "INSERT INTO journal_lines (entry_id, line_no, account_id, debit, credit) VALUES (?, 1, ?, 100, 0), (?, 2, ?, 0, 100)",
      [id, cash, id, revenue],
    );
    await rawFails(
      "UPDATE journal_entries SET status = 'posted', entry_number = 1, posted_at = NOW() WHERE id = ?",
      [id],
      /open fiscal period/,
    );
  });

  it("refuses lines that are both sides, neither side, or negative", async () => {
    const { companyId, cash } = await freshCompany();
    const id = await rawDraft(companyId);
    const insert = "INSERT INTO journal_lines (entry_id, line_no, account_id, debit, credit) VALUES (?, ?, ?, ?, ?)";
    await rawFails(insert, [id, 1, cash, 5, 5], /journal_lines_one_side_chk/);
    await rawFails(insert, [id, 2, cash, 0, 0], /journal_lines_one_side_chk/);
    await rawFails(insert, [id, 3, cash, -5, 0], /journal_lines_one_side_chk/);
  });

  it("refuses a line using another company's account", async () => {
    const { companyId } = await freshCompany();
    const other = await freshCompany();
    const id = await rawDraft(companyId);
    await rawFails(
      "INSERT INTO journal_lines (entry_id, line_no, account_id, debit) VALUES (?, 1, ?, 5)",
      [id, other.cash],
      /another company/,
    );
  });

  it("refuses overlapping fiscal periods", async () => {
    const { companyId } = await freshCompany();
    await rawFails(
      "INSERT INTO fiscal_periods (company_id, name, start_date, end_date) VALUES (?, 'Overlap', '2026-03-15', '2026-04-15')",
      [companyId],
      /cannot overlap/,
    );
  });
});
