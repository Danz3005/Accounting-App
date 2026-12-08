import { createHash } from "node:crypto";
import { and, asc, desc, eq, isNull, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import type { Executor, Tx } from "@/db";
import {
  bankReconciliationLines,
  bankReconciliations,
  bankStatementImports,
  bankStatementLines,
  companies,
  journalEntries,
  journalLines,
  users,
} from "@/db/schema";
import { parseCsv } from "@/lib/csv";
import { addDays } from "@/lib/dates";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { money } from "@/lib/money";
import { getBankAccount, lockBankAccount, onStatementSql, ownCreditSql, ownDebitSql, saveCsvMapping } from "./accounts";
import { detectStatementFormat, parseOfx, parseQif, qifOptionsSchema, type StatementFormat, type StatementInfo } from "./formats";
import {
  csvMappingSchema,
  mapStatementRows,
  MAX_STATEMENT_BYTES,
  MAX_STATEMENT_ROWS,
  type CsvMapping,
  type MappedStatement,
  type StatementRow,
} from "./mapping";

// Imported bank statements and their matches to the books.
//
// A statement row is the bank's record of money moving. It never posts
// anything: it is matched to one posted line of the bank's ledger account
// with the same amount and direction (or ignored), and a ledger line matches
// at most one row. Matches can change until a completed reconciliation has
// cleared the ledger line.

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

/** Identifies a row for duplicate detection: same date, amount, description and reference. */
export function statementLineHash(row: Pick<StatementRow, "date" | "amount" | "description" | "reference">): string {
  const key = [row.date, money(row.amount).toFixed(4), row.description.toLowerCase(), (row.reference ?? "").toLowerCase()];
  return createHash("sha256").update(key.join("\u001f")).digest("hex");
}

export interface ImportPreview {
  format: StatementFormat;
  rows: Array<StatementRow & { duplicate: boolean }>;
  errors: Array<{ row: number; message: string }>;
  /** Rows that would be imported / are already there / have no amount. */
  newCount: number;
  duplicateCount: number;
  blankCount: number;
}

interface ReadFile {
  format: StatementFormat;
  /** CSV only: the column mapping, remembered on the bank account. */
  mapping: CsvMapping | null;
  mapped: MappedStatement;
  info: StatementInfo | null;
}

/**
 * Reads a statement file. The format is decided from the file itself (never
 * from what the browser says): OFX / QFX and QIF describe their own columns,
 * CSV needs the mapping, QIF how its dates and numbers are written.
 */
function readFile(text: string, mappingInput: unknown): ReadFile {
  if (typeof text !== "string" || text.trim() === "") throw new LedgerError("VALIDATION", "Choose a statement file to import.");
  if (Buffer.byteLength(text, "utf8") > MAX_STATEMENT_BYTES) {
    throw new LedgerError("VALIDATION", "The file is larger than 1 MB. Split it into shorter periods.");
  }
  const tooLong = () =>
    new LedgerError("VALIDATION", `The file has more than ${MAX_STATEMENT_ROWS} rows. Split it into shorter periods.`);
  const format = detectStatementFormat(text);
  if (format === "csv") {
    const parsed = csvMappingSchema.safeParse(mappingInput);
    if (!parsed.success) throw new LedgerError("VALIDATION", "Choose which column holds the date, the description and the amount.");
    const cells = parseCsv(text);
    if (cells.length > MAX_STATEMENT_ROWS + 1) throw tooLong();
    return { format, mapping: parsed.data, mapped: mapStatementRows(cells, parsed.data), info: null };
  }
  let statement;
  if (format === "ofx") {
    statement = parseOfx(text);
  } else {
    const options = qifOptionsSchema.safeParse(mappingInput);
    if (!options.success) throw new LedgerError("VALIDATION", "Choose how the file writes its dates and amounts.");
    statement = parseQif(text, options.data);
  }
  if (statement.fileError) throw new LedgerError("VALIDATION", statement.fileError);
  if (statement.rows.length + statement.errors.length > MAX_STATEMENT_ROWS) throw tooLong();
  return { format, mapping: null, mapped: statement, info: statement.info };
}

/**
 * A file that names its currency (OFX does) must be in the bank account's:
 * amounts are never converted on the way in.
 */
async function assertFileCurrency(db: Executor, companyId: number, bankAccountId: number, info: StatementInfo | null) {
  if (!info?.currency) return;
  const bank = await getBankAccount(db, companyId, bankAccountId);
  const [company] = await db.select({ base: companies.baseCurrency }).from(companies).where(eq(companies.id, companyId));
  const own = bank.currency ?? company?.base;
  if (own && info.currency !== own) {
    throw new LedgerError(
      "VALIDATION",
      `The file is in ${info.currency}, but this bank account is in ${own}. Choose the ${info.currency} account.`,
    );
  }
}

/**
 * Marks the rows the bank account already has. The nth identical row of a
 * file is a duplicate only when the account already holds n of them, so two
 * real identical payments on one day both import, and importing an
 * overlapping file again adds nothing twice.
 */
async function withDuplicates(db: Executor, bankAccountId: number, rows: StatementRow[]) {
  const existing = await db
    .select({ lineHash: bankStatementLines.lineHash, occurrence: bankStatementLines.occurrence })
    .from(bankStatementLines)
    .where(eq(bankStatementLines.bankAccountId, bankAccountId));
  const have = new Set(existing.map((e) => `${e.lineHash}:${e.occurrence}`));
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const lineHash = statementLineHash(row);
    const occurrence = (seen.get(lineHash) ?? 0) + 1;
    seen.set(lineHash, occurrence);
    return { ...row, lineHash, occurrence, duplicate: have.has(`${lineHash}:${occurrence}`) };
  });
}

/** Reads a file with a mapping and reports what importing it would do. Changes nothing. */
export async function previewImport(
  db: Executor,
  companyId: number,
  bankAccountId: number,
  input: { text: string; mapping: unknown },
): Promise<ImportPreview> {
  const { format, mapped, info } = readFile(input.text, input.mapping);
  await getBankAccount(db, companyId, bankAccountId);
  await assertFileCurrency(db, companyId, bankAccountId, info);
  const rows = await withDuplicates(db, bankAccountId, mapped.rows);
  const duplicateCount = rows.filter((r) => r.duplicate).length;
  return {
    format,
    rows: rows.map(({ row, date, description, reference, amount, duplicate }) => ({
      row,
      date,
      description,
      reference,
      amount,
      duplicate,
    })),
    errors: mapped.errors,
    newCount: rows.length - duplicateCount,
    duplicateCount,
    blankCount: mapped.blank,
  };
}

/**
 * Imports a statement file. All or nothing: a row that can't be read stops
 * the import. Rows already imported are skipped. The mapping is remembered
 * on the bank account.
 */
export async function importStatement(
  db: Executor,
  companyId: number,
  bankAccountId: number,
  input: { fileName: string; text: string; mapping: unknown },
): Promise<{ importId: number | null; imported: number; skipped: number }> {
  const { format, mapping, mapped, info } = readFile(input.text, input.mapping);
  if (mapped.errors.length > 0) {
    const shown = mapped.errors.slice(0, 5).map((e) => `Row ${e.row}: ${e.message}`);
    const more = mapped.errors.length > 5 ? ` (and ${mapped.errors.length - 5} more)` : "";
    throw new LedgerError("VALIDATION", `Nothing was imported. ${shown.join(" ")}${more}`);
  }
  if (mapped.rows.length === 0) throw new LedgerError("VALIDATION", "The file has no rows with an amount.");

  return runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const bank = await lockBankAccount(tx, companyId, bankAccountId);
    if (!bank.isActive) throw new LedgerError("VALIDATION", "This bank account is inactive.");
    await assertFileCurrency(tx, companyId, bankAccountId, info);
    if (mapping) await saveCsvMapping(tx, bankAccountId, mapping);
    const rows = await withDuplicates(tx, bankAccountId, mapped.rows);
    const fresh = rows.filter((r) => !r.duplicate);
    const skipped = rows.length - fresh.length;
    if (fresh.length === 0) return { importId: null, imported: 0, skipped };

    const [{ id: importId }] = await tx
      .insert(bankStatementImports)
      .values({
        companyId,
        bankAccountId,
        fileName: (input.fileName || `statement.${format}`).slice(0, 255),
        rowsImported: fresh.length,
        rowsSkipped: skipped,
        importedBy: currentActor()?.userId ?? null,
      })
      .$returningId();
    for (let i = 0; i < fresh.length; i += 500) {
      await tx.insert(bankStatementLines).values(
        fresh.slice(i, i + 500).map((r) => ({
          companyId,
          bankAccountId,
          importId,
          lineDate: r.date,
          description: r.description,
          reference: r.reference,
          amount: r.amount,
          lineHash: r.lineHash,
          occurrence: r.occurrence,
        })),
      );
    }
    await writeAudit(tx, {
      companyId,
      entityType: "bank_statement_import",
      entityId: importId,
      action: "import",
      details: { bankAccountId, fileName: input.fileName, imported: fresh.length, skipped },
    });
    return { importId, imported: fresh.length, skipped };
  });
}

export async function listImports(db: Executor, companyId: number, bankAccountId: number) {
  return db
    .select({
      id: bankStatementImports.id,
      fileName: bankStatementImports.fileName,
      rowsImported: bankStatementImports.rowsImported,
      rowsSkipped: bankStatementImports.rowsSkipped,
      createdAt: bankStatementImports.createdAt,
      importedBy: users.name,
      matched: sql<number>`(SELECT COUNT(*) FROM bank_statement_lines s
         WHERE s.import_id = ${bankStatementImports.id} AND s.journal_line_id IS NOT NULL)`,
      firstDate: sql<string | null>`(SELECT DATE_FORMAT(MIN(s.line_date), '%Y-%m-%d') FROM bank_statement_lines s WHERE s.import_id = ${bankStatementImports.id})`,
      lastDate: sql<string | null>`(SELECT DATE_FORMAT(MAX(s.line_date), '%Y-%m-%d') FROM bank_statement_lines s WHERE s.import_id = ${bankStatementImports.id})`,
    })
    .from(bankStatementImports)
    .leftJoin(users, eq(users.id, bankStatementImports.importedBy))
    .where(and(eq(bankStatementImports.companyId, companyId), eq(bankStatementImports.bankAccountId, bankAccountId)))
    .orderBy(desc(bankStatementImports.id));
}

/** Removes an import and its rows, allowed only while none of them is matched. */
export async function removeImport(db: Executor, companyId: number, importId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const [imp] = await tx
      .select()
      .from(bankStatementImports)
      .where(and(eq(bankStatementImports.companyId, companyId), eq(bankStatementImports.id, importId)))
      .for("update");
    if (!imp) throw new LedgerError("NOT_FOUND", "Import not found.");
    const [matched] = await tx
      .select({ id: bankStatementLines.id })
      .from(bankStatementLines)
      .where(and(eq(bankStatementLines.importId, importId), sql`${bankStatementLines.journalLineId} IS NOT NULL`))
      .limit(1);
    if (matched) {
      throw new LedgerError("IMMUTABLE", "Some rows of this import are matched to the books. Unmatch them before removing it.");
    }
    await tx.delete(bankStatementLines).where(eq(bankStatementLines.importId, importId));
    await tx.delete(bankStatementImports).where(eq(bankStatementImports.id, importId));
    await writeAudit(tx, {
      companyId,
      entityType: "bank_statement_import",
      entityId: importId,
      action: "remove",
      details: { bankAccountId: imp.bankAccountId, fileName: imp.fileName, rows: imp.rowsImported },
    });
  });
}

// ---------------------------------------------------------------------------
// Statement rows
// ---------------------------------------------------------------------------

export type StatementFilter = "review" | "matched" | "ignored" | "all";

export interface StatementLineView {
  id: number;
  date: string;
  description: string;
  reference: string | null;
  /** Signed: positive is money in. */
  amount: string;
  ignored: boolean;
  match: {
    lineId: number;
    entryId: number;
    entryNumber: number;
    entryDate: string;
    description: string;
    /** Cleared by a completed reconciliation: the match can't change any more. */
    locked: boolean;
    /** The matched entry was voided since: the row needs a new match. */
    voided: boolean;
  } | null;
}

export async function listStatementLines(
  db: Executor,
  companyId: number,
  bankAccountId: number,
  opts: { filter?: StatementFilter; upTo?: string; limit?: number } = {},
): Promise<StatementLineView[]> {
  const filter = opts.filter ?? "all";
  const reversal = alias(journalEntries, "reversal");
  const conds = [eq(bankStatementLines.companyId, companyId), eq(bankStatementLines.bankAccountId, bankAccountId)];
  if (filter === "review") conds.push(isNull(bankStatementLines.journalLineId), eq(bankStatementLines.ignored, false));
  if (filter === "matched") conds.push(sql`${bankStatementLines.journalLineId} IS NOT NULL`);
  if (filter === "ignored") conds.push(eq(bankStatementLines.ignored, true));
  if (opts.upTo) conds.push(lte(bankStatementLines.lineDate, opts.upTo));
  const rows = await db
    .select({
      id: bankStatementLines.id,
      date: bankStatementLines.lineDate,
      description: bankStatementLines.description,
      reference: bankStatementLines.reference,
      amount: bankStatementLines.amount,
      ignored: bankStatementLines.ignored,
      lineId: journalLines.id,
      entryId: journalEntries.id,
      entryNumber: journalEntries.entryNumber,
      entryDate: journalEntries.entryDate,
      entryDescription: journalEntries.description,
      reversedById: reversal.id,
      locked: sql<number>`EXISTS (SELECT 1 FROM bank_reconciliation_lines c
                                    JOIN bank_reconciliations r ON r.id = c.reconciliation_id
                                   WHERE c.journal_line_id = ${bankStatementLines.journalLineId} AND r.status = 'completed')`,
    })
    .from(bankStatementLines)
    .leftJoin(journalLines, eq(journalLines.id, bankStatementLines.journalLineId))
    .leftJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .leftJoin(reversal, eq(reversal.reversalOfId, journalEntries.id))
    .where(and(...conds))
    .orderBy(desc(bankStatementLines.lineDate), desc(bankStatementLines.id))
    .limit(opts.limit ?? 1000);
  return rows.map((r) => ({
    id: r.id,
    date: r.date,
    description: r.description,
    reference: r.reference,
    amount: r.amount,
    ignored: r.ignored,
    match:
      r.lineId === null
        ? null
        : {
            lineId: r.lineId,
            entryId: r.entryId!,
            entryNumber: r.entryNumber ?? 0,
            entryDate: r.entryDate!,
            description: r.entryDescription!,
            locked: Boolean(Number(r.locked)),
            voided: r.reversedById !== null && !Number(r.locked),
          },
  }));
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

export interface MatchCandidate {
  lineId: number;
  entryId: number;
  entryNumber: number;
  entryDate: string;
  description: string;
  reference: string | null;
  /** Signed like a statement row: positive is money in. */
  amount: string;
}

/**
 * Ledger lines a statement row could match: posted lines of the bank's
 * ledger account that no row is matched to, no reconciliation has cleared,
 * and that are not part of a void.
 */
async function freeLedgerLines(db: Executor, companyId: number, ledgerAccountId: number): Promise<MatchCandidate[]> {
  const reversal = alias(journalEntries, "reversal");
  const matched = alias(bankStatementLines, "matched");
  const rows = await db
    .select({
      lineId: journalLines.id,
      entryId: journalEntries.id,
      entryNumber: journalEntries.entryNumber,
      entryDate: journalEntries.entryDate,
      description: journalEntries.description,
      reference: journalEntries.reference,
      debit: ownDebitSql,
      credit: ownCreditSql,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .leftJoin(matched, eq(matched.journalLineId, journalLines.id))
    .leftJoin(bankReconciliationLines, eq(bankReconciliationLines.journalLineId, journalLines.id))
    .leftJoin(bankReconciliations, eq(bankReconciliations.id, bankReconciliationLines.reconciliationId))
    .leftJoin(reversal, eq(reversal.reversalOfId, journalEntries.id))
    .where(
      and(
        eq(journalLines.accountId, ledgerAccountId),
        eq(journalEntries.companyId, companyId),
        eq(journalEntries.status, "posted"),
        isNull(journalEntries.reversalOfId),
        isNull(reversal.id),
        isNull(matched.id),
        onStatementSql,
        sql`(${bankReconciliations.id} IS NULL OR ${bankReconciliations.status} = 'open')`,
      ),
    )
    .orderBy(asc(journalEntries.entryDate), asc(journalEntries.entryNumber));
  return rows.map((r) => ({
    lineId: r.lineId,
    entryId: r.entryId,
    entryNumber: r.entryNumber ?? 0,
    entryDate: r.entryDate,
    description: r.description,
    reference: r.reference,
    amount: money(r.debit).minus(r.credit).toFixed(4),
  }));
}

/** Document numbers and references of an entry that a bank description might quote. */
function entryTokens(c: MatchCandidate): string[] {
  const tokens: string[] = [...(c.description.match(/[A-Za-z]{2,}-\d{2,}/g) ?? [])];
  if (c.reference && c.reference.trim().length >= 3) tokens.push(c.reference.trim());
  return tokens.map((t) => t.toLowerCase());
}

/** How far before and after a statement row's date its ledger line may be dated. */
const DAYS_BEFORE = 7;
const DAYS_AFTER = 3;

export interface MatchSuggestion {
  /** The one line that fits, when it is clear; null when there are none or several to choose from. */
  suggested: MatchCandidate | null;
  /** Unmatched lines of the same amount, closest to the row's date first (at most 25). */
  candidates: MatchCandidate[];
}

/**
 * For each row waiting for review, the ledger lines it could match.
 * A line is suggested when it is the only one of that amount dated from 7
 * days before to 3 days after the row; among several, one whose document
 * number or reference appears in the bank's description wins. A line is
 * suggested for one row only.
 */
export async function suggestMatches(
  db: Executor,
  companyId: number,
  bankAccountId: number,
): Promise<Map<number, MatchSuggestion>> {
  const bank = await getBankAccount(db, companyId, bankAccountId);
  const [rows, free] = await Promise.all([
    listStatementLines(db, companyId, bankAccountId, { filter: "review", limit: 5000 }),
    freeLedgerLines(db, companyId, bank.accountId),
  ]);
  const byAmount = new Map<string, MatchCandidate[]>();
  for (const c of free) byAmount.set(c.amount, [...(byAmount.get(c.amount) ?? []), c]);

  const taken = new Set<number>();
  const out = new Map<number, MatchSuggestion>();
  const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
  // Oldest rows first, so each takes the earliest line that fits.
  for (const row of [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)) {
    const from = addDays(row.date, -DAYS_BEFORE);
    const to = addDays(row.date, DAYS_AFTER);
    // Every free line of the amount is offered, closest first; only those near the date can be suggested.
    const candidates = [...(byAmount.get(money(row.amount).toFixed(4)) ?? [])].sort(
      (a, b) => days(a.entryDate, row.date) - days(b.entryDate, row.date) || a.lineId - b.lineId,
    );
    const available = candidates.filter((c) => c.entryDate >= from && c.entryDate <= to && !taken.has(c.lineId));
    let suggested: MatchCandidate | null = null;
    if (available.length === 1) suggested = available[0];
    else if (available.length > 1) {
      const text = `${row.description} ${row.reference ?? ""}`.toLowerCase();
      const quoted = available.filter((c) => entryTokens(c).some((t) => text.includes(t)));
      if (quoted.length === 1) suggested = quoted[0];
    }
    if (suggested) taken.add(suggested.lineId);
    out.set(row.id, { suggested, candidates: candidates.slice(0, 25) });
  }
  return out;
}

async function lockStatementLine(tx: Tx, companyId: number, id: number) {
  const [line] = await tx
    .select()
    .from(bankStatementLines)
    .where(and(eq(bankStatementLines.companyId, companyId), eq(bankStatementLines.id, id)))
    .for("update");
  if (!line) throw new LedgerError("NOT_FOUND", "Statement row not found.");
  return line;
}

async function isLocked(tx: Tx, journalLineId: number): Promise<boolean> {
  const [row] = await tx
    .select({ id: bankReconciliationLines.id })
    .from(bankReconciliationLines)
    .innerJoin(bankReconciliations, eq(bankReconciliations.id, bankReconciliationLines.reconciliationId))
    .where(and(eq(bankReconciliationLines.journalLineId, journalLineId), eq(bankReconciliations.status, "completed")))
    .limit(1);
  return Boolean(row);
}

/** Matches within an open transaction (company already locked). Also used right after posting an entry for a row. */
export async function matchWithin(tx: Tx, companyId: number, statementLineId: number, journalLineId: number) {
  const row = await lockStatementLine(tx, companyId, statementLineId);
  if (row.ignored) throw new LedgerError("VALIDATION", "This row is ignored. Restore it before matching it.");
  if (row.journalLineId) throw new LedgerError("CONFLICT", "This row is already matched. Unmatch it first.");
  const bank = await lockBankAccount(tx, companyId, row.bankAccountId);
  const [line] = await tx
    .select({
      id: journalLines.id,
      accountId: journalLines.accountId,
      debit: ownDebitSql,
      credit: ownCreditSql,
      status: journalEntries.status,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(eq(journalLines.id, journalLineId), eq(journalEntries.companyId, companyId)));
  if (!line || line.status !== "posted" || line.accountId !== bank.accountId) {
    throw new LedgerError("VALIDATION", "Choose a posted line on this bank account.");
  }
  if (!money(line.debit).minus(line.credit).eq(row.amount)) {
    throw new LedgerError("VALIDATION", "The line must have the same amount and direction as the statement row.");
  }
  const [other] = await tx
    .select({ id: bankStatementLines.id })
    .from(bankStatementLines)
    .where(eq(bankStatementLines.journalLineId, journalLineId));
  if (other) throw new LedgerError("CONFLICT", "That line is already matched to another statement row.");
  await tx.update(bankStatementLines).set({ journalLineId }).where(eq(bankStatementLines.id, statementLineId));
  return row;
}

export async function matchLine(db: Executor, companyId: number, statementLineId: number, journalLineId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    await matchWithin(tx, companyId, statementLineId, journalLineId);
  });
}

export async function unmatchLine(db: Executor, companyId: number, statementLineId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const row = await lockStatementLine(tx, companyId, statementLineId);
    if (!row.journalLineId) return;
    if (await isLocked(tx, row.journalLineId)) {
      throw new LedgerError("IMMUTABLE", "This match is part of a completed reconciliation and can't be changed.");
    }
    await tx.update(bankStatementLines).set({ journalLineId: null }).where(eq(bankStatementLines.id, statementLineId));
  });
}

/** Ignores a row that needs nothing in the books (or restores it). */
export async function setIgnored(db: Executor, companyId: number, statementLineId: number, ignored: boolean): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const row = await lockStatementLine(tx, companyId, statementLineId);
    if (ignored && row.journalLineId) throw new LedgerError("VALIDATION", "This row is matched. Unmatch it before ignoring it.");
    await tx.update(bankStatementLines).set({ ignored }).where(eq(bankStatementLines.id, statementLineId));
  });
}

/** Accepts every clear suggestion of a bank account. Returns how many rows were matched. */
export async function acceptSuggestions(db: Executor, companyId: number, bankAccountId: number): Promise<number> {
  return runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    await lockBankAccount(tx, companyId, bankAccountId);
    const suggestions = await suggestMatches(tx, companyId, bankAccountId);
    let n = 0;
    for (const [rowId, s] of suggestions) {
      if (!s.suggested) continue;
      await matchWithin(tx, companyId, rowId, s.suggested.lineId);
      n++;
    }
    return n;
  });
}

/**
 * Matches a row to the bank line of a journal entry just posted for it (a
 * payment recorded from the row). Returns false, changing nothing, when the
 * entry has no line of the row's amount on its bank account.
 */
export async function matchEntryToStatementLine(
  db: Executor,
  companyId: number,
  statementLineId: number,
  entryId: number,
): Promise<boolean> {
  return runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const row = await lockStatementLine(tx, companyId, statementLineId);
    if (row.ignored || row.journalLineId) return false;
    const bank = await lockBankAccount(tx, companyId, row.bankAccountId);
    const lines = await tx
      .select({ id: journalLines.id, debit: ownDebitSql, credit: ownCreditSql })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .where(
        and(
          eq(journalEntries.id, entryId),
          eq(journalEntries.companyId, companyId),
          eq(journalEntries.status, "posted"),
          eq(journalLines.accountId, bank.accountId),
        ),
      );
    const line = lines.find((l) => money(l.debit).minus(l.credit).eq(row.amount));
    if (!line) return false;
    const [other] = await tx
      .select({ id: bankStatementLines.id })
      .from(bankStatementLines)
      .where(eq(bankStatementLines.journalLineId, line.id));
    if (other) return false;
    await tx.update(bankStatementLines).set({ journalLineId: line.id }).where(eq(bankStatementLines.id, statementLineId));
    return true;
  });
}

export async function getStatementLine(db: Executor, companyId: number, statementLineId: number) {
  const [row] = await db
    .select()
    .from(bankStatementLines)
    .where(and(eq(bankStatementLines.companyId, companyId), eq(bankStatementLines.id, statementLineId)));
  if (!row) throw new LedgerError("NOT_FOUND", "Statement row not found.");
  return row;
}

/**
 * After a payment was recorded from a statement row: matches the row to the
 * payment's bank line and returns the page to go back to, or null when it
 * could not be matched (another amount or bank account was entered), in
 * which case the row simply stays in the review list.
 */
export async function matchToStatementRow(
  db: Executor,
  companyId: number,
  statementLineId: number,
  entryId: number,
): Promise<string | null> {
  try {
    const matched = await matchEntryToStatementLine(db, companyId, statementLineId, entryId);
    if (!matched) return null;
    const row = await getStatementLine(db, companyId, statementLineId);
    return `/banking/${row.bankAccountId}`;
  } catch (err) {
    // The payment is recorded either way; a row that can't be found is not a reason to fail it.
    if (err instanceof LedgerError) return null;
    throw err;
  }
}
