import { and, eq, isNotNull, ne } from "drizzle-orm";
import type { Executor } from "@/db";
import { accounts, bills, customers, invoices, items, journalEntries, suppliers } from "@/db/schema";
import { DATE_FORMAT_LABELS, parseAmount, parseDate } from "@/lib/imports/values";
import { isIsoDate } from "@/lib/dates";
import { createInvoice } from "@/lib/invoicing/invoices";
import { createEntry, normalizeEntry } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { money } from "@/lib/money";
import { createOpeningDocument, listOpeningDocuments, type OpeningKind } from "@/lib/opening/documents";
import { getOpeningAccount } from "@/lib/opening/settings";
import { createBill } from "@/lib/purchasing/bills";
import { listTaxCodes } from "@/lib/tax/codes";
import {
  groupImportRows,
  IMPORT_LABELS,
  isLineKind,
  type DocumentKind,
  type ImportDocument,
  type ImportField,
  type ImportMapping,
  type ImportRow,
} from "./fields";

// Importing documents from a CSV file. Invoices, bills and journal entries
// have one row per line and are saved as drafts by the functions their forms
// use (createInvoice, createBill, createEntry): the import never issues or
// posts them. The unpaid invoices and bills brought over from another system
// have one row each and are posted at once by createOpeningDocument, exactly
// as when they are typed. A document that is already there is skipped.

type RowIssue = { row: number; message: string };

/** What the import adds to: the counts and messages `importRecords` returns. */
export interface DocumentImportResult {
  imported: number;
  skipped: number;
  errors: RowIssue[];
}

const invalid = (message: string) => new LedgerError("VALIDATION", message);
const lower = (text: string) => text.trim().toLowerCase();

/** The company's tax codes and accounts by their code, lower case. */
export async function codeMaps(db: Executor, companyId: number) {
  const [codes, accountRows] = await Promise.all([
    listTaxCodes(db, companyId),
    db.select({ id: accounts.id, code: accounts.code }).from(accounts).where(eq(accounts.companyId, companyId)),
  ]);
  return {
    taxCodes: new Map(codes.map((c) => [c.code.toLowerCase(), c.id])),
    accountIds: new Map(accountRows.map((a) => [a.code.toLowerCase(), a.id])),
  };
}

/** How the file's dates, numbers and codes are read. Every miss is an error for the row. */
function readers(mapping: ImportMapping, maps: Awaited<ReturnType<typeof codeMaps>>) {
  return {
    date(text: string, what: string): string {
      const iso = parseDate(text, mapping.dateFormat);
      if (!iso) throw invalid(`${what} "${text}" doesn't fit the date format chosen: ${DATE_FORMAT_LABELS[mapping.dateFormat]}.`);
      return iso;
    },
    /** A signed decimal string, or null when the cell is blank. A percent sign is fine on a rate. */
    number(text: string, what: string): string | null {
      if (!text) return null;
      try {
        return parseAmount(text.replace(/%$/, ""), mapping.decimal);
      } catch {
        throw invalid(`${what} "${text}" is not a number.`);
      }
    },
    /** Rates keep up to 8 decimals, so they are not read as amounts. */
    rate: (text: string): string | null => (text ? (mapping.decimal === "," ? text.replace(",", ".") : text) : null),
    taxCode(text: string): number | null {
      if (!text) return null;
      const id = maps.taxCodes.get(lower(text));
      if (!id) throw invalid(`There is no tax code "${text}". Add it under Settings → Tax codes first.`);
      return id;
    },
    account(text: string): number | null {
      if (!text) return null;
      const id = maps.accountIds.get(lower(text));
      if (!id) throw invalid(`There is no account with the code "${text}".`);
      return id;
    },
  };
}
type Readers = ReturnType<typeof readers>;

interface Party {
  id: number;
  name: string;
  currency: string | null;
}

/** Customers or suppliers by name. Names are not unique, so a name can hold more than one. */
async function partiesByName(db: Executor, companyId: number, table: typeof customers | typeof suppliers) {
  const rows = await db.select({ id: table.id, name: table.name, currency: table.currency }).from(table).where(eq(table.companyId, companyId));
  const byName = new Map<string, Party[]>();
  for (const r of rows) byName.set(lower(r.name), [...(byName.get(lower(r.name)) ?? []), r]);
  return (name: string, what: "customer" | "supplier"): Party => {
    const found = byName.get(lower(name)) ?? [];
    if (found.length === 0) throw invalid(`There is no ${what} called "${name}". Add or import your ${what}s first.`);
    if (found.length > 1) throw invalid(`More than one ${what} is called "${name}". Rename one of them, or enter this by hand.`);
    return found[0];
  };
}

/** Runs one reader per row and collects what each says, so a check lists every bad row of a document. */
function readLines<T>(rows: ImportRow[], read: (row: ImportRow) => T | null): { lines: Array<{ row: number; line: T }>; issues: RowIssue[] } {
  const lines: Array<{ row: number; line: T }> = [];
  const issues: RowIssue[] = [];
  for (const r of rows) {
    try {
      const line = read(r);
      if (line !== null) lines.push({ row: r.row, line });
    } catch (err) {
      if (!(err instanceof LedgerError)) throw err;
      issues.push({ row: r.row, message: err.message });
    }
  }
  return { lines, issues };
}

/** What a rule said about a document, as messages for its rows: the form's line errors name the file's rows. */
function issuesOf(err: LedgerError, row: number, lines: Array<{ row: number }>): RowIssue[] {
  const lineErrors = err.details?.lineErrors as Record<number, string> | undefined;
  if (lineErrors && Object.keys(lineErrors).length > 0) {
    return Object.entries(lineErrors).map(([i, message]) => ({ row: lines[Number(i)]?.row ?? row, message: `${message}.` }));
  }
  return [{ row, message: err.message }];
}

/** Thrown by a saver whose rows could not be read: the messages are already per row. */
class RowIssues extends Error {
  constructor(public readonly issues: RowIssue[]) {
    super("Some rows are invalid.");
  }
}

type Saver = (doc: ImportDocument) => Promise<boolean>;

/**
 * Invoices: saved as drafts by createInvoice. The reference is the file's
 * Reference, or the invoice number when that is blank. Already there = a
 * non-void invoice of that customer with the same reference that was here
 * before the import (two invoices of one file may share a reference).
 */
async function invoiceSaver(tx: Executor, companyId: number, read: Readers): Promise<Saver> {
  const [customer, itemRows, existing] = await Promise.all([
    partiesByName(tx, companyId, customers),
    tx
      .select({
        id: items.id,
        sku: items.sku,
        name: items.name,
        description: items.description,
        salePrice: items.salePrice,
        taxRate: items.taxRate,
        taxCodeId: items.taxCodeId,
        revenueAccountId: items.revenueAccountId,
      })
      .from(items)
      .where(eq(items.companyId, companyId)),
    tx
      .select({ customerId: invoices.customerId, reference: invoices.reference })
      .from(invoices)
      .where(and(eq(invoices.companyId, companyId), ne(invoices.status, "void"), isNotNull(invoices.reference))),
  ]);
  const seen = new Set(existing.map((e) => `${e.customerId}\n${lower(e.reference!)}`));
  const bySku = new Map(itemRows.filter((i) => i.sku).map((i) => [lower(i.sku!), i]));
  const byName = new Map<string, typeof itemRows>();
  for (const i of itemRows) byName.set(lower(i.name), [...(byName.get(lower(i.name)) ?? []), i]);
  const item = (text: string) => {
    if (!text) return null;
    const sku = bySku.get(lower(text));
    if (sku) return sku;
    const named = byName.get(lower(text)) ?? [];
    if (named.length === 0) throw invalid(`There is no product or service with the SKU or name "${text}".`);
    if (named.length > 1) throw invalid(`More than one product or service is called "${text}". Use its SKU.`);
    return named[0];
  };

  return async (doc) => {
    const who = customer(doc.header.customer, "customer");
    const reference = doc.header.reference || doc.number;
    if (seen.has(`${who.id}\n${lower(reference)}`)) return false;
    const issueDate = read.date(doc.header.issueDate, "The issue date");
    const dueDate = doc.header.dueDate ? read.date(doc.header.dueDate, "The due date") : issueDate;
    const { lines, issues } = readLines(doc.lines, ({ values: v }) => {
      // A row that only carries the invoice's own columns is not a line.
      if (!v.item && !v.description && !v.quantity && !v.unitPrice && !v.revenueAccount) return null;
      const it = item(v.item);
      const unitPrice = read.number(v.unitPrice, "The unit price");
      if (it && unitPrice === null && who.currency) {
        throw invalid(`Enter the unit price: ${who.name} is invoiced in ${who.currency} and the item's price is not.`);
      }
      const taxCodeId = read.taxCode(v.taxCode);
      const taxRate = read.number(v.taxRate, "The tax rate");
      // The item's own tax applies only when the row says nothing about tax.
      const ownTax = taxCodeId !== null || taxRate !== null;
      return {
        itemId: it?.id ?? null,
        description: v.description || it?.description || it?.name || "",
        quantity: read.number(v.quantity, "The quantity") ?? "1",
        unitPrice: unitPrice ?? it?.salePrice ?? null,
        taxCodeId: ownTax ? taxCodeId : (it?.taxCodeId ?? null),
        taxRate: taxCodeId ? null : ownTax ? taxRate : (it?.taxRate ?? null),
        revenueAccountId: read.account(v.revenueAccount) ?? it?.revenueAccountId ?? null,
      };
    });
    if (issues.length > 0) throw new RowIssues(issues);
    if (lines.length === 0) throw invalid(`Invoice ${doc.number} has no lines: give it a description and a price, or an item.`);
    try {
      await createInvoice(tx, companyId, {
        customerId: who.id,
        issueDate,
        dueDate,
        reference,
        notes: doc.header.notes,
        exchangeRate: read.rate(doc.header.exchangeRate ?? ""),
        lines: lines.map((l) => l.line),
      });
    } catch (err) {
      if (err instanceof LedgerError) throw new RowIssues(issuesOf(err, doc.row, lines));
      throw err;
    }
    return true;
  };
}

/** Bills: saved as drafts by createBill. Already there = a non-void bill of that supplier with the same supplier invoice number. */
async function billSaver(tx: Executor, companyId: number, read: Readers): Promise<Saver> {
  const [supplier, existing] = await Promise.all([
    partiesByName(tx, companyId, suppliers),
    tx
      .select({ supplierId: bills.supplierId, reference: bills.supplierReference })
      .from(bills)
      .where(and(eq(bills.companyId, companyId), ne(bills.status, "void"), isNotNull(bills.supplierReference))),
  ]);
  const seen = new Set(existing.map((e) => `${e.supplierId}\n${lower(e.reference!)}`));

  return async (doc) => {
    const who = supplier(doc.header.supplier, "supplier");
    const key = `${who.id}\n${lower(doc.number)}`;
    if (seen.has(key)) return false;
    const billDate = read.date(doc.header.billDate, "The bill date");
    const dueDate = doc.header.dueDate ? read.date(doc.header.dueDate, "The due date") : null;
    const { lines, issues } = readLines(doc.lines, ({ values: v }) => {
      const taxCodeId = read.taxCode(v.taxCode);
      return {
        description: v.description,
        accountId: read.account(v.account),
        quantity: read.number(v.quantity, "The quantity") ?? "1",
        unitPrice: read.number(v.unitPrice, "The unit price"),
        taxCodeId,
        taxRate: taxCodeId ? null : read.number(v.taxRate, "The tax rate"),
      };
    });
    if (issues.length > 0) throw new RowIssues(issues);
    try {
      await createBill(tx, companyId, {
        supplierId: who.id,
        billDate,
        dueDate,
        supplierReference: doc.number,
        notes: doc.header.notes,
        exchangeRate: read.rate(doc.header.exchangeRate ?? ""),
        lines: lines.map((l) => l.line),
      });
    } catch (err) {
      if (err instanceof LedgerError) throw new RowIssues(issuesOf(err, doc.row, lines));
      throw err;
    }
    seen.add(key);
    return true;
  };
}

/**
 * Journal entries: saved as drafts by createEntry, and only when they
 * balance. The reference is the file's Reference, or the entry number when
 * that is blank. Already there = an entry that was here before the import
 * with the same reference on the same date (two entries of one file may
 * share a reference: they have different numbers).
 */
async function entrySaver(tx: Executor, companyId: number, read: Readers): Promise<Saver> {
  const existing = await tx
    .select({ reference: journalEntries.reference, date: journalEntries.entryDate })
    .from(journalEntries)
    .where(and(eq(journalEntries.companyId, companyId), isNotNull(journalEntries.reference)));
  const seen = new Set(existing.map((e) => `${String(e.date).slice(0, 10)}\n${lower(e.reference!)}`));
  /** One side of a line: blank and zero are nothing, and an amount belongs in its own column. */
  const side = (text: string, what: "debit" | "credit") => {
    const n = read.number(text, `The ${what}`);
    if (n === null || money(n).isZero()) return null;
    if (money(n).lt(0)) throw invalid(`The ${what} can't be negative. Put the amount in the ${what === "debit" ? "credit" : "debit"} column.`);
    return n;
  };

  return async (doc) => {
    const date = read.date(doc.header.date, "The date");
    const reference = doc.header.reference || doc.number;
    if (seen.has(`${date}\n${lower(reference)}`)) return false;
    const { lines, issues } = readLines(doc.lines, ({ values: v }) => ({
      accountId: read.account(v.accountCode)!,
      debit: side(v.debit, "debit"),
      credit: side(v.credit, "credit"),
      memo: v.memo,
      foreignAmount: read.number(v.foreignAmount ?? "", "The amount in currency"),
    }));
    if (issues.length > 0) throw new RowIssues(issues);
    const input = { date, description: doc.header.description, reference, lines: lines.map((l) => l.line) };
    try {
      // A draft may be out of balance when typed; a file that doesn't balance is a mistake in the file.
      normalizeEntry(input, { requireBalanced: true });
      await createEntry(tx, companyId, input);
    } catch (err) {
      if (!(err instanceof LedgerError)) throw err;
      const issues = issuesOf(err, doc.row, lines);
      if (err.code === "UNBALANCED") issues[0].message = `Entry ${doc.number} does not balance. ${err.message}`;
      throw new RowIssues(issues);
    }
    return true;
  };
}

/**
 * Opening documents: one row each, posted at once by createOpeningDocument.
 * A negative amount is unused credit. Already there = an opening document of
 * the same kind for the same customer or supplier with the same number.
 */
async function openingSaver(
  tx: Executor,
  companyId: number,
  side: "customer" | "supplier",
  read: Readers,
  openingDate: string | null | undefined,
): Promise<(row: ImportRow) => Promise<boolean>> {
  if (!openingDate || !isIsoDate(openingDate)) throw invalid("Enter the opening date.");
  if (!(await getOpeningAccount(tx, companyId))) throw invalid("Choose the opening balance account first, under Settings → Opening balances.");
  const [party, existing] = await Promise.all([
    partiesByName(tx, companyId, side === "customer" ? customers : suppliers),
    listOpeningDocuments(tx, companyId),
  ]);
  const keyOf = (kind: OpeningKind, partyId: number, number: string) => `${kind}\n${partyId}\n${lower(number)}`;
  const seen = new Set(existing.filter((d) => d.status !== "void" && d.reference).map((d) => keyOf(d.kind, d.partyId, d.reference!)));

  return async ({ values: v }) => {
    const who = party(v.party, side);
    const amount = read.number(v.amount, "The amount");
    if (amount === null || money(amount).isZero()) throw invalid("Enter the amount still open. A negative amount is unused credit.");
    const credit = money(amount).lt(0);
    const kind: OpeningKind = side === "customer" ? (credit ? "credit-note" : "invoice") : credit ? "supplier-credit" : "bill";
    const key = keyOf(kind, who.id, v.number);
    if (seen.has(key)) return false;
    await createOpeningDocument(tx, companyId, {
      kind,
      partyId: who.id,
      date: openingDate,
      dueDate: !credit && v.dueDate ? read.date(v.dueDate, "The due date") : null,
      reference: v.number,
      amount: money(amount).abs().toFixed(4),
      exchangeRate: read.rate(v.exchangeRate ?? ""),
      notes: v.notes,
    });
    seen.add(key);
    return true;
  };
}

/**
 * Saves the documents of a file inside the import's transaction and adds to
 * its result: how many were saved and skipped (documents, not rows) and every
 * row that could not be. Nothing is rolled back here; `importRecords` does
 * that when there is any error.
 */
export async function importDocuments(
  tx: Executor,
  companyId: number,
  kind: DocumentKind,
  fields: ImportField[],
  rows: ImportRow[],
  mapping: ImportMapping,
  options: { openingDate?: string | null },
  result: DocumentImportResult,
): Promise<void> {
  const read = readers(mapping, await codeMaps(tx, companyId));
  const attempt = async (row: number, save: () => Promise<boolean>) => {
    try {
      if (await save()) result.imported++;
      else result.skipped++;
    } catch (err) {
      // A rule said no: report it and keep reading, so one check lists every problem.
      if (err instanceof RowIssues) result.errors.push(...err.issues);
      else if (err instanceof LedgerError) result.errors.push({ row, message: err.message });
      else throw err;
    }
  };

  if (!isLineKind(kind)) {
    const save = await openingSaver(tx, companyId, kind === "opening-customers" ? "customer" : "supplier", read, options.openingDate);
    for (const row of rows) await attempt(row.row, () => save(row));
    return;
  }
  const grouped = groupImportRows(kind, fields, rows);
  result.errors.push(...grouped.errors);
  if (grouped.documents.length === 0 && grouped.errors.length === 0) throw invalid(`The file has no ${IMPORT_LABELS[kind].many}.`);
  const save = await (kind === "invoices" ? invoiceSaver : kind === "bills" ? billSaver : entrySaver)(tx, companyId, read);
  for (const doc of grouped.documents) await attempt(doc.row, () => save(doc));
}
