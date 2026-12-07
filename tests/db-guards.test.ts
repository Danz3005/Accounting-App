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

  it("keeps the cash flow category on balance sheet accounts only", async () => {
    const { cash, revenue } = await freshCompany();
    await rawFails("UPDATE accounts SET cash_flow_category = NULL WHERE id = ?", [cash], /accounts_cash_flow_chk/);
    await rawFails("UPDATE accounts SET cash_flow_category = 'operating' WHERE id = ?", [revenue], /accounts_cash_flow_chk/);
  });
});

describe("banking guards", () => {
  const bankId = async (companyId: number, accountId: number) => {
    const [rows] = await pool().query("SELECT id FROM bank_accounts WHERE company_id = ? AND account_id = ?", [companyId, accountId]);
    return (rows as Array<{ id: number }>)[0].id;
  };
  const insertId = async (sql: string, params: unknown[]) => (await pool().query<ResultSetHeader>(sql, params))[0].insertId;
  const startRec =
    "INSERT INTO bank_reconciliations (company_id, bank_account_id, statement_date, opening_balance, closing_balance) VALUES (?, ?, ?, ?, ?)";
  const clear = "INSERT INTO bank_reconciliation_lines (company_id, reconciliation_id, journal_line_id) VALUES (?, ?, ?)";

  /** A posted 100.00 deposit on 10 Jan and a completed reconciliation that cleared it. */
  async function reconciled() {
    const ctx = await postedEntry();
    const bank = await bankId(ctx.companyId, ctx.cash);
    const bankLine = ctx.entry.lines.find((l) => l.accountId === ctx.cash)!.id;
    const rec = await insertId(startRec, [ctx.companyId, bank, "2026-01-31", 0, 100]);
    await pool().query(clear, [ctx.companyId, rec, bankLine]);
    await pool().query("UPDATE bank_reconciliations SET status = 'completed', completed_at = NOW(3) WHERE id = ?", [rec]);
    return { ...ctx, bank, bankLine, rec };
  }

  it("only lets a postable, non-control asset that is not receivables be a bank account", async () => {
    const { companyId, receivable, capital, cash, acct } = await freshCompany();
    const other = await freshCompany();
    const insert = "INSERT INTO bank_accounts (company_id, account_id) VALUES (?, ?)";
    await rawFails(insert, [companyId, receivable], /receivable account cannot be a bank account/);
    await rawFails(insert, [companyId, capital], /postable asset account/);
    await rawFails(insert, [companyId, acct("1000")], /postable asset account/);
    await rawFails(insert, [companyId, other.acct("1500")], /postable asset account/);
    await rawFails(insert, [companyId, cash], /bank_accounts_account_uq|Duplicate/);
    await rawFails(
      "UPDATE bank_accounts SET account_id = ? WHERE company_id = ? AND account_id = ?",
      [acct("1500"), companyId, cash],
      /cannot move to another company or ledger account/,
    );
  });

  it("starts reconciliations open, in date order, from the last closing balance", async () => {
    const { companyId, bank, rec } = await reconciled();
    await rawFails(
      "INSERT INTO bank_reconciliations (company_id, bank_account_id, statement_date, opening_balance, closing_balance, status, completed_at) VALUES (?, ?, '2026-02-28', 100, 100, 'completed', NOW(3))",
      [companyId, bank],
      /starts open/,
    );
    await rawFails(startRec, [companyId, bank, "2026-01-31", 100, 100], /must be after the last reconciliation/);
    await rawFails(startRec, [companyId, bank, "2026-01-15", 100, 100], /must be after the last reconciliation/);
    await rawFails(startRec, [companyId, bank, "2026-02-28", 0, 100], /opening balance must be the closing balance/);
    const next = await insertId(startRec, [companyId, bank, "2026-02-28", 100, 100]);
    await rawFails(startRec, [companyId, bank, "2026-03-31", 100, 100], /already has a reconciliation in progress/);
    // With a later one, the first cannot be reopened.
    await rawFails(
      "UPDATE bank_reconciliations SET status = 'open', completed_at = NULL WHERE id = ?",
      [rec],
      /only the latest reconciliation/,
    );
    await pool().query("DELETE FROM bank_reconciliations WHERE id = ?", [next]);
    await pool().query("UPDATE bank_reconciliations SET status = 'open', completed_at = NULL WHERE id = ?", [rec]);
  });

  it("completes a reconciliation only when the cleared balance equals the statement", async () => {
    const { companyId, cash, entry } = await postedEntry();
    const bank = await bankId(companyId, cash);
    const rec = await insertId(startRec, [companyId, bank, "2026-01-31", 0, 80]);
    const complete = "UPDATE bank_reconciliations SET status = 'completed', completed_at = NOW(3) WHERE id = ?";
    await rawFails(complete, [rec], /cleared balance does not equal/);
    await pool().query(clear, [companyId, rec, entry.lines.find((l) => l.accountId === cash)!.id]);
    await rawFails(complete, [rec], /cleared balance does not equal/); // 100 cleared, statement says 80
    await rawFails("UPDATE bank_reconciliations SET statement_date = '2026-02-01' WHERE id = ?", [rec], /cannot change/);
    await rawFails("UPDATE bank_reconciliations SET opening_balance = 20 WHERE id = ?", [rec], /cannot change/);
    await pool().query("UPDATE bank_reconciliations SET closing_balance = 100 WHERE id = ?", [rec]);
    await pool().query(complete, [rec]);
  });

  it("locks a completed reconciliation and its cleared lines", async () => {
    const { rec, bankLine, companyId } = await reconciled();
    await rawFails("UPDATE bank_reconciliations SET closing_balance = 5 WHERE id = ?", [rec], /locked/);
    await rawFails("UPDATE bank_reconciliations SET notes = 'x' WHERE id = ?", [rec], /locked/);
    await rawFails("DELETE FROM bank_reconciliation_lines WHERE reconciliation_id = ?", [rec], /locked/);
    await rawFails("DELETE FROM bank_reconciliations WHERE id = ?", [rec], /cannot be deleted|foreign key/i);
    await rawFails(clear, [companyId, rec, bankLine], /locked|Duplicate/);
    await rawFails("UPDATE bank_reconciliation_lines SET journal_line_id = journal_line_id WHERE reconciliation_id = ?", [rec], /cannot be changed/);
  });

  it("only clears posted lines of the bank account dated up to the statement, and each once", async () => {
    const { companyId, bank, bankLine, cash, revenue, entry } = await reconciled();
    const later = await createEntry(
      db,
      companyId,
      { date: "2026-03-05", description: "Later", lines: [{ accountId: cash, debit: "40" }, { accountId: revenue, credit: "40" }] },
      { post: true },
    );
    const draft = await createEntry(db, companyId, {
      date: "2026-02-05",
      description: "Draft",
      lines: [{ accountId: cash, debit: "7" }, { accountId: revenue, credit: "7" }],
    });
    const other = await postedEntry();
    const rec = await insertId(startRec, [companyId, bank, "2026-02-28", 100, 100]);
    const lineOf = (e: typeof entry, accountId: number) => e.lines.find((l) => l.accountId === accountId)!.id;
    await rawFails(clear, [companyId, rec, lineOf(later, cash)], /dated after the statement date/);
    await rawFails(clear, [companyId, rec, lineOf(draft, cash)], /only posted lines/);
    await rawFails(clear, [companyId, rec, lineOf(entry, revenue)], /not on this bank account/);
    await rawFails(clear, [companyId, rec, lineOf(other.entry, other.cash)], /only posted lines of the same company/);
    await rawFails(clear, [companyId, rec, bankLine], /bank_rec_lines_line_uq|Duplicate/); // cleared by January
  });

  it("keeps imported rows as the bank wrote them and their matches honest", async () => {
    const { companyId, bank, bankLine, entry, revenue } = await reconciled();
    const imp = await insertId("INSERT INTO bank_statement_imports (company_id, bank_account_id, file_name) VALUES (?, ?, 'x.csv')", [
      companyId,
      bank,
    ]);
    const insert =
      "INSERT INTO bank_statement_lines (company_id, bank_account_id, import_id, line_date, description, amount, line_hash, occurrence, journal_line_id) VALUES (?, ?, ?, '2026-01-10', 'Deposit', ?, ?, ?, ?)";
    await rawFails(insert, [companyId, bank, imp, 100, "h", 1, bankLine], /imported unmatched/);
    await rawFails(insert, [companyId, bank, imp, 0, "h", 1, null], /bank_lines_amount_chk/);
    const row = await insertId(insert, [companyId, bank, imp, 100, "h", 1, null]);
    const wrong = await insertId(insert, [companyId, bank, imp, 60, "h", 2, null]);
    const out = await insertId(insert, [companyId, bank, imp, -100, "h2", 1, null]);
    await rawFails(insert, [companyId, bank, imp, 100, "h", 1, null], /bank_lines_dedupe_uq|Duplicate/);

    await rawFails("UPDATE bank_statement_lines SET amount = 99 WHERE id = ?", [row], /cannot be changed/);
    await rawFails("UPDATE bank_statement_lines SET line_date = '2026-01-11' WHERE id = ?", [row], /cannot be changed/);
    await rawFails("UPDATE bank_statement_imports SET file_name = 'y.csv' WHERE id = ?", [imp], /cannot be changed/);

    const match = "UPDATE bank_statement_lines SET journal_line_id = ? WHERE id = ?";
    await rawFails(match, [bankLine, wrong], /same amount and direction/);
    await rawFails(match, [bankLine, out], /same amount and direction/);
    await rawFails(match, [entry.lines.find((l) => l.accountId === revenue)!.id, row], /posted line on its own bank account/);
    await pool().query(match, [bankLine, row]);
    await rawFails("UPDATE bank_statement_lines SET ignored = 1 WHERE id = ?", [row], /bank_lines_ignored_chk/);
    // The line was cleared by a completed reconciliation: the match is final.
    await rawFails(match, [null, row], /completed reconciliation/);
    await rawFails("DELETE FROM bank_statement_lines WHERE id = ?", [row], /matched statement row cannot be deleted/);
    await pool().query("DELETE FROM bank_statement_lines WHERE id = ?", [wrong]);
  });
});
