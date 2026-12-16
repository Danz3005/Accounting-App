import { and, asc, eq, gte, inArray, lt, lte, sql } from "drizzle-orm";
import type { Executor } from "@/db";
import {
  accounts,
  bills,
  companies,
  creditNotes,
  customers,
  invoices,
  journalEntries,
  journalLines,
  supplierCredits,
  suppliers,
  taxCodes,
  taxTransactions,
  type TaxSide,
} from "@/db/schema";
import { isIsoDate, lastDayOfMonth } from "@/lib/dates";
import { formatCreditNoteNumber, formatInvoiceNumber } from "@/lib/invoicing/calc";
import { LedgerError } from "@/lib/ledger/errors";
import { money, toDbAmount } from "@/lib/money";
import { formatTaxRate } from "./format";

// The tax report: tax charged on sales less tax reclaimed on purchases for a
// period, by tax code, in base currency. It is rebuilt from tax_transactions
// (posted documents only; a void counts on its void date) and tied to the
// tax account: balance at the start + net tax + other entries = balance at
// the end.

export interface TaxReportRow {
  taxCodeId: number | null;
  /** Null for lines without a tax code. */
  code: string | null;
  /** The code's name, "No tax", or the bare rate for taxed lines without a code. */
  name: string;
  rate: string;
  net: string;
  tax: string;
}

export interface TaxReportSection {
  rows: TaxReportRow[];
  net: string;
  tax: string;
}

export interface TaxReport {
  from: string;
  to: string;
  sales: TaxReportSection;
  purchases: TaxReportSection;
  /** Tax on sales less tax on purchases: positive is owed to the tax office. */
  netTax: string;
  /** The accounts the tax was posted to (normally one). Empty when no tax account is set and no tax was ever posted. */
  accounts: Array<{ id: number; code: string; name: string }>;
  /** Balance owed on those accounts the day before `from`, and on `to`. */
  opening: string;
  closing: string;
  /** Lines on those accounts that are not a document's tax line: payments to the tax office, manual entries. */
  other: string;
  /** closing - (opening + netTax + other). Zero when the report ties to the ledger. */
  difference: string;
  reconciles: boolean;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The two-month period a date falls in (Jan–Feb, Mar–Apr, … Nov–Dec), for the
 * dashboard's tax figure. Only a grouping of the tax report: it makes no claim
 * about any tax office's periods.
 */
export function taxPeriodOf(date: string): { from: string; to: string; label: string } {
  if (!isIsoDate(date)) throw new LedgerError("VALIDATION", "Enter a valid date.");
  const year = Number(date.slice(0, 4));
  const first = Number(date.slice(5, 7)) % 2 === 1 ? Number(date.slice(5, 7)) : Number(date.slice(5, 7)) - 1;
  return {
    from: `${year}-${String(first).padStart(2, "0")}-01`,
    to: lastDayOfMonth(year, first + 1),
    label: `${MONTHS[first - 1]}–${MONTHS[first]} ${year}`,
  };
}

function assertRange(from: string, to: string) {
  if (!isIsoDate(from) || !isIsoDate(to)) throw new LedgerError("VALIDATION", "Enter valid from and to dates.");
  if (to < from) throw new LedgerError("VALIDATION", "The to date cannot be before the from date.");
}

const rowName = (code: string | null, name: string | null, rate: string) =>
  code ? (name ?? code) : money(rate).isZero() ? "No tax" : `${formatTaxRate(rate)} (no tax code)`;

export async function taxReport(db: Executor, companyId: number, opts: { from: string; to: string }): Promise<TaxReport> {
  assertRange(opts.from, opts.to);
  const grouped = await db
    .select({
      side: taxTransactions.side,
      taxCodeId: taxTransactions.taxCodeId,
      code: taxCodes.code,
      name: taxCodes.name,
      rate: taxTransactions.rate,
      net: sql<string>`SUM(${taxTransactions.net})`,
      tax: sql<string>`SUM(${taxTransactions.tax})`,
    })
    .from(taxTransactions)
    .leftJoin(taxCodes, eq(taxCodes.id, taxTransactions.taxCodeId))
    .where(
      and(eq(taxTransactions.companyId, companyId), gte(taxTransactions.taxDate, opts.from), lte(taxTransactions.taxDate, opts.to)),
    )
    .groupBy(taxTransactions.side, taxTransactions.taxCodeId, taxTransactions.rate, taxCodes.code, taxCodes.name)
    // Codes first (by code), then lines without a code by rate.
    .orderBy(sql`${taxCodes.code} IS NULL`, asc(taxCodes.code), asc(taxTransactions.rate));

  const section = (side: TaxSide): TaxReportSection => {
    const rows = grouped
      .filter((g) => g.side === side && !(money(g.net).isZero() && money(g.tax).isZero()))
      .map((g) => ({
        taxCodeId: g.taxCodeId,
        code: g.code,
        name: rowName(g.code, g.name, g.rate),
        rate: g.rate,
        net: toDbAmount(money(g.net)),
        tax: toDbAmount(money(g.tax)),
      }));
    return {
      rows,
      net: toDbAmount(rows.reduce((s, r) => s.plus(r.net), money(0))),
      tax: toDbAmount(rows.reduce((s, r) => s.plus(r.tax), money(0))),
    };
  };
  const sales = section("sale");
  const purchases = section("purchase");
  const netTax = money(sales.tax).minus(purchases.tax);

  // Every account document tax was ever posted to, plus the one in use now.
  const [company] = await db
    .select({ salesTaxAccountId: companies.salesTaxAccountId })
    .from(companies)
    .where(eq(companies.id, companyId));
  if (!company) throw new LedgerError("NOT_FOUND", `Company ${companyId} not found.`);
  const usedAccounts = await db
    .selectDistinct({ id: taxTransactions.accountId })
    .from(taxTransactions)
    .where(and(eq(taxTransactions.companyId, companyId), sql`${taxTransactions.accountId} IS NOT NULL`));
  const accountIds = [...new Set([company.salesTaxAccountId, ...usedAccounts.map((a) => a.id)].filter((v): v is number => v !== null))];

  let opening = money(0);
  let closing = money(0);
  let other = money(0);
  let taxAccounts: TaxReport["accounts"] = [];
  if (accountIds.length > 0) {
    taxAccounts = await db
      .select({ id: accounts.id, code: accounts.code, name: accounts.name })
      .from(accounts)
      .where(and(eq(accounts.companyId, companyId), inArray(accounts.id, accountIds)))
      .orderBy(asc(accounts.code));
    // A liability: credits less debits is what is owed.
    const owed = sql<string>`COALESCE(SUM(${journalLines.credit} - ${journalLines.debit}), 0)`;
    const onTaxAccounts = and(
      eq(journalEntries.companyId, companyId),
      eq(journalEntries.status, "posted"),
      inArray(journalLines.accountId, accountIds),
    );
    const balance = async (...conds: Parameters<typeof and>) => {
      const [row] = await db
        .select({ owed })
        .from(journalLines)
        .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
        .where(and(onTaxAccounts, ...conds));
      return money(row.owed);
    };
    opening = await balance(lt(journalEntries.entryDate, opts.from));
    closing = await balance(lte(journalEntries.entryDate, opts.to));
    // Everything but the documents' own tax lines: an entry's line on the account its tax rows name.
    // A bill may still debit an account that used to be the tax account; that line is not tax.
    other = await balance(
      gte(journalEntries.entryDate, opts.from),
      lte(journalEntries.entryDate, opts.to),
      sql`NOT EXISTS (SELECT 1 FROM tax_transactions tt WHERE tt.journal_entry_id = ${journalEntries.id} AND tt.account_id = ${journalLines.accountId})`,
    );
  }
  const difference = closing.minus(opening.plus(netTax).plus(other));
  return {
    from: opts.from,
    to: opts.to,
    sales,
    purchases,
    netTax: toDbAmount(netTax),
    accounts: taxAccounts,
    opening: toDbAmount(opening),
    closing: toDbAmount(closing),
    other: toDbAmount(other),
    difference: toDbAmount(difference),
    reconciles: difference.isZero(),
  };
}

export interface TaxTransactionRow {
  id: number;
  date: string;
  side: TaxSide;
  /** "INV-0001", "CN-0001", "BILL-0001" or "SCN-0001". */
  document: string;
  /** Where the document opens in the app. */
  href: string;
  /** True for the mirror rows of a voided document. */
  isVoid: boolean;
  party: string;
  code: string | null;
  name: string;
  rate: string;
  net: string;
  tax: string;
}

/** Every tax row of the period, oldest first: what the report's totals are made of. */
export async function listTaxTransactions(
  db: Executor,
  companyId: number,
  opts: { from: string; to: string; limit?: number },
): Promise<TaxTransactionRow[]> {
  assertRange(opts.from, opts.to);
  const rows = await db
    .select({
      id: taxTransactions.id,
      date: taxTransactions.taxDate,
      side: taxTransactions.side,
      rate: taxTransactions.rate,
      net: taxTransactions.net,
      tax: taxTransactions.tax,
      journalEntryId: taxTransactions.journalEntryId,
      code: taxCodes.code,
      name: taxCodes.name,
      invoiceId: taxTransactions.invoiceId,
      creditNoteId: taxTransactions.creditNoteId,
      billId: taxTransactions.billId,
      supplierCreditId: taxTransactions.supplierCreditId,
      invoiceNumber: invoices.invoiceNumber,
      invoiceVoidEntry: invoices.voidEntryId,
      creditNoteNumber: creditNotes.creditNoteNumber,
      creditNoteVoidEntry: creditNotes.voidEntryId,
      billNumber: bills.billNumber,
      billVoidEntry: bills.voidEntryId,
      supplierCreditNumber: supplierCredits.creditNumber,
      supplierCreditVoidEntry: supplierCredits.voidEntryId,
      customer: customers.name,
      supplier: suppliers.name,
    })
    .from(taxTransactions)
    .leftJoin(taxCodes, eq(taxCodes.id, taxTransactions.taxCodeId))
    .leftJoin(invoices, eq(invoices.id, taxTransactions.invoiceId))
    .leftJoin(creditNotes, eq(creditNotes.id, taxTransactions.creditNoteId))
    .leftJoin(bills, eq(bills.id, taxTransactions.billId))
    .leftJoin(supplierCredits, eq(supplierCredits.id, taxTransactions.supplierCreditId))
    .leftJoin(customers, sql`${customers.id} = COALESCE(${invoices.customerId}, ${creditNotes.customerId})`)
    .leftJoin(suppliers, sql`${suppliers.id} = COALESCE(${bills.supplierId}, ${supplierCredits.supplierId})`)
    .where(
      and(eq(taxTransactions.companyId, companyId), gte(taxTransactions.taxDate, opts.from), lte(taxTransactions.taxDate, opts.to)),
    )
    .orderBy(asc(taxTransactions.taxDate), asc(taxTransactions.id))
    .limit(opts.limit ?? 20_000);
  return rows.map((r) => {
    const voidEntry = r.invoiceVoidEntry ?? r.creditNoteVoidEntry ?? r.billVoidEntry ?? r.supplierCreditVoidEntry;
    const pad = (n: number | null) => String(n ?? 0).padStart(4, "0");
    return {
      id: r.id,
      date: r.date,
      side: r.side,
      document: r.invoiceId
        ? formatInvoiceNumber(r.invoiceNumber)
        : r.creditNoteId
          ? formatCreditNoteNumber(r.creditNoteNumber)
          : r.supplierCreditId
            ? `SCN-${pad(r.supplierCreditNumber)}`
            : `BILL-${pad(r.billNumber)}`,
      href: r.invoiceId
        ? `/invoices/${r.invoiceId}`
        : r.creditNoteId
          ? `/credit-notes/${r.creditNoteId}`
          : r.supplierCreditId
            ? `/supplier-credits/${r.supplierCreditId}`
            : `/bills/${r.billId}`,
      isVoid: voidEntry !== null && voidEntry === r.journalEntryId,
      party: r.customer ?? r.supplier ?? "",
      code: r.code,
      name: rowName(r.code, r.name, r.rate),
      rate: r.rate,
      net: r.net,
      tax: r.tax,
    };
  });
}
