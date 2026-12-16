import { and, asc, eq, isNotNull, lte, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import type Decimal from "decimal.js";
import type { Executor } from "@/db";
import { companies, customers, invoices, journalEntries } from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { openItemsRevaluation } from "@/lib/currency/revaluation";
import { accountNet } from "@/lib/inventory/module";
import { LedgerError } from "@/lib/ledger/errors";
import { money, sum, toDbAmount } from "@/lib/money";
import { formatInvoiceNumber } from "./calc";

// Aged receivables: what each customer owed on a given date, by how far past
// due. Rebuilt from history, so an earlier date gives the same answer it gave
// then: invoices voided later still count, payments, credit notes, credit
// applied and refunds made or voided later do not. Unused customer credit
// (unapplied payments, credit notes) on that date is shown per customer and
// netted off, so the total reconciles to Accounts Receivable.
//
// The company-wide report is in base currency: foreign invoices and credit
// count at the value they were booked at, and a revaluation shows as its own
// line on the one day it sits in the ledger. For one customer the report is
// in that customer's currency.

export const AGING_BUCKETS = ["current", "d1_30", "d31_60", "d61_90", "d90_plus"] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];
export const AGING_BUCKET_LABELS: Record<AgingBucket, string> = {
  current: "Current",
  d1_30: "1–30 days",
  d31_60: "31–60 days",
  d61_90: "61–90 days",
  d90_plus: "Over 90 days",
};

/** The bucket for an invoice that is daysPastDue days past its due date (0 or less: not yet due). */
export function agingBucket(daysPastDue: number): AgingBucket {
  if (daysPastDue <= 0) return "current";
  if (daysPastDue <= 30) return "d1_30";
  if (daysPastDue <= 60) return "d31_60";
  if (daysPastDue <= 90) return "d61_90";
  return "d90_plus";
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const emptyBuckets = (): Record<AgingBucket, Decimal> =>
  Object.fromEntries(AGING_BUCKETS.map((b) => [b, money(0)])) as Record<AgingBucket, Decimal>;
const toStrings = (b: Record<AgingBucket, Decimal>) =>
  Object.fromEntries(AGING_BUCKETS.map((k) => [k, toDbAmount(b[k])])) as Record<AgingBucket, string>;

export interface AgedInvoice {
  id: number;
  label: string;
  issueDate: string;
  dueDate: string;
  total: string;
  paid: string;
  balance: string;
  daysPastDue: number;
  bucket: AgingBucket;
  /** A foreign invoice: its currency and the balance in it (the figures above are then in base currency). */
  currency: string | null;
  foreignBalance: string | null;
}

export interface AgedCustomer {
  customerId: number;
  name: string;
  buckets: Record<AgingBucket, string>;
  /** Unused credit on the date (positive; subtracted in total). */
  credit: string;
  /** Owed on invoices minus credit. */
  total: string;
  invoices: AgedInvoice[];
}

export interface AgedReceivables {
  asOf: string;
  customers: AgedCustomer[];
  totals: Record<AgingBucket, string>;
  credit: string;
  /**
   * Unrealised exchange difference in receivables on the date (a revaluation
   * dated asOf, undone the next day). Zero on any other date.
   */
  revaluation: string;
  total: string;
  /** The currency of the figures: null = the base currency, else the one customer's currency. */
  currency: string | null;
  /** Accounts Receivable in the ledger on the same date. */
  ledgerBalance: string;
  difference: string;
  matches: boolean;
}

export async function agedReceivables(
  db: Executor,
  companyId: number,
  opts: { asOf: string; customerId?: number },
): Promise<AgedReceivables> {
  const { asOf } = opts;
  if (!isIsoDate(asOf)) throw new LedgerError("VALIDATION", "Enter a valid as-of date.");

  // One customer: in their own currency. Everyone: in base currency at booked values.
  let ownCurrency: string | null = null;
  if (opts.customerId) {
    const [c] = await db
      .select({ currency: customers.currency })
      .from(customers)
      .where(and(eq(customers.companyId, companyId), eq(customers.id, opts.customerId)));
    ownCurrency = c?.currency ?? null;
  }
  const inBase = !opts.customerId;

  // Paid or credited on or before asOf by payments and credit notes that
  // were not voided by then (`col`: in the invoice's currency, or the booked base value settled).
  const paidAsOfSql = (col: "amount" | "base_amount") => sql<string>`(COALESCE((
    SELECT SUM(pa.${sql.raw(col)}) FROM payment_allocations pa
    JOIN customer_payments cp ON cp.id = pa.payment_id
    LEFT JOIN journal_entries pv ON pv.id = cp.void_entry_id
    WHERE pa.invoice_id = invoices.id AND pa.applied_date <= ${asOf}
      AND (cp.void_entry_id IS NULL OR pv.entry_date > ${asOf})), 0) + COALESCE((
    SELECT SUM(ca.${sql.raw(col)}) FROM credit_note_allocations ca
    JOIN credit_notes cn ON cn.id = ca.credit_note_id
    LEFT JOIN journal_entries cv ON cv.id = cn.void_entry_id
    WHERE ca.invoice_id = invoices.id AND ca.applied_date <= ${asOf}
      AND (cn.void_entry_id IS NULL OR cv.entry_date > ${asOf})), 0))`;
  const voidEntry = alias(journalEntries, "void_entry");

  const conds: SQL[] = [
    eq(invoices.companyId, companyId),
    isNotNull(invoices.invoiceNumber), // issued at some point (drafts have none)
    lte(invoices.issueDate, asOf),
    sql`(${invoices.voidEntryId} IS NULL OR ${voidEntry.entryDate} > ${asOf})`,
  ];
  if (opts.customerId) conds.push(eq(invoices.customerId, opts.customerId));

  const [rows, [company]] = await Promise.all([
    db
      .select({
        id: invoices.id,
        invoiceNumber: invoices.invoiceNumber,
        customerId: invoices.customerId,
        customerName: customers.name,
        issueDate: invoices.issueDate,
        dueDate: invoices.dueDate,
        total: invoices.total,
        paid: paidAsOfSql("amount"),
        currency: invoices.currency,
        baseTotal: invoices.baseTotal,
        paidBase: paidAsOfSql("base_amount"),
      })
      .from(invoices)
      .innerJoin(customers, eq(customers.id, invoices.customerId))
      .leftJoin(voidEntry, eq(voidEntry.id, invoices.voidEntryId))
      .where(and(...conds))
      .orderBy(asc(customers.name), asc(invoices.dueDate), asc(invoices.invoiceNumber)),
    db.select({ ar: companies.receivableAccountId }).from(companies).where(eq(companies.id, companyId)),
  ]);

  const credits = await creditAsOf(db, companyId, asOf, inBase, opts.customerId);
  type Row = { name: string; buckets: Record<AgingBucket, Decimal>; credit: Decimal; invoices: AgedInvoice[] };
  const byCustomer = new Map<number, Row>();
  const customerRow = (id: number, name: string) => {
    let c = byCustomer.get(id);
    if (!c) {
      c = { name, buckets: emptyBuckets(), credit: money(0), invoices: [] };
      byCustomer.set(id, c);
    }
    return c;
  };
  const totals = emptyBuckets();
  for (const r of rows) {
    const ownBalance = money(r.total).minus(r.paid);
    if (ownBalance.lte(0)) continue;
    const balance = inBase ? money(r.baseTotal).minus(r.paidBase) : ownBalance;
    const daysPastDue = daysBetween(r.dueDate, asOf);
    const bucket = agingBucket(daysPastDue);
    const c = customerRow(r.customerId, r.customerName);
    c.buckets[bucket] = c.buckets[bucket].plus(balance);
    totals[bucket] = totals[bucket].plus(balance);
    c.invoices.push({
      id: r.id,
      label: formatInvoiceNumber(r.invoiceNumber),
      issueDate: r.issueDate,
      dueDate: r.dueDate,
      total: toDbAmount(money(inBase ? r.baseTotal : r.total)),
      paid: toDbAmount(money(inBase ? r.paidBase : r.paid)),
      balance: toDbAmount(balance),
      daysPastDue: Math.max(0, daysPastDue),
      bucket,
      currency: inBase ? r.currency : null,
      foreignBalance: inBase && r.currency ? toDbAmount(ownBalance) : null,
    });
  }

  let creditTotal = money(0);
  for (const cr of credits) {
    if (!cr.credit.gt(0)) continue;
    customerRow(cr.customerId, cr.name).credit = cr.credit;
    creditTotal = creditTotal.plus(cr.credit);
  }
  // A revaluation sits in receivables for one day; the documents never change for it.
  const revaluation = company?.ar && inBase ? await openItemsRevaluation(db, companyId, company.ar, asOf) : money(0);
  const total = sum(AGING_BUCKETS.map((b) => totals[b]))
    .minus(creditTotal)
    .plus(revaluation);
  // The ledger check only makes sense for the whole company.
  const ledger =
    company?.ar && !opts.customerId ? money(await accountNet(db, companyId, company.ar, asOf)) : total;
  return {
    asOf,
    customers: [...byCustomer.entries()]
      .sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(([customerId, c]) => ({
        customerId,
        name: c.name,
        buckets: toStrings(c.buckets),
        credit: toDbAmount(c.credit),
        total: toDbAmount(sum(AGING_BUCKETS.map((b) => c.buckets[b])).minus(c.credit)),
        invoices: c.invoices,
      })),
    totals: toStrings(totals),
    credit: toDbAmount(creditTotal),
    revaluation: toDbAmount(revaluation),
    total: toDbAmount(total),
    currency: ownCurrency,
    ledgerBalance: toDbAmount(ledger),
    difference: toDbAmount(ledger.minus(total)),
    matches: ledger.eq(total),
  };
}

/**
 * What was owed on invoices on the aging date, before unused credit (the invoice list's Outstanding and
 * Overdue, as of that date): the stat cards compare today's figures with it.
 */
export function owedOnInvoices(ar: AgedReceivables) {
  const open = ar.customers.flatMap((c) => c.invoices);
  return {
    outstanding: toDbAmount(sum(AGING_BUCKETS.map((b) => ar.totals[b]))),
    outstandingCount: open.length,
    overdue: toDbAmount(sum(AGING_BUCKETS.filter((b) => b !== "current").map((b) => ar.totals[b]))),
    overdueCount: open.filter((i) => i.daysPastDue > 0).length,
  };
}

/**
 * Open documents (aged invoices or bills) due on or before a date, overdue
 * ones included: how many, and what is still owed on them (base currency).
 */
export function dueBy(items: Array<{ dueDate: string; balance: string }>, until: string) {
  const due = items.filter((i) => i.dueDate <= until);
  return { count: due.length, total: toDbAmount(sum(due.map((i) => i.balance))) };
}

export interface TopDebtor {
  customerId: number;
  name: string;
  /** What the customer owes on the aging date, net of their unused credit. */
  owed: string;
  /** Days past due of their oldest overdue invoice; 0 when nothing is overdue. */
  daysLate: number;
}

/** The customers who owe the most on the aging date, largest first (then by name). */
export function topDebtors(ar: AgedReceivables, limit = 5): TopDebtor[] {
  return ar.customers
    .filter((c) => money(c.total).gt(0))
    .map((c) => ({
      customerId: c.customerId,
      name: c.name,
      owed: c.total,
      daysLate: Math.max(0, ...c.invoices.map((i) => i.daysPastDue)),
    }))
    .sort((a, b) => money(b.owed).comparedTo(a.owed) || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/**
 * Unused credit per customer on a date: payments and credit notes dated on
 * or before it and not voided by then, minus what had been applied and
 * refunded (by refunds not voided by then) on or before it.
 */
async function creditAsOf(db: Executor, companyId: number, asOf: string, inBase: boolean, customerId?: number) {
  const byCustomer = customerId ? sql`AND x.customer_id = ${customerId}` : sql``;
  // In base currency: what the credit is carried at (the source side of each allocation and refund).
  const amount = sql.raw(inBase ? "x.base_amount" : "x.amount");
  const noteTotal = sql.raw(inBase ? "x.base_total" : "x.total");
  const used = sql.raw(inBase ? "source_base_amount" : "amount");
  const refundedAsOf = (col: "payment_id" | "credit_note_id") => sql`COALESCE((
      SELECT SUM(r.${used}) FROM customer_refunds r
      LEFT JOIN journal_entries rv ON rv.id = r.void_entry_id
      WHERE r.${sql.raw(col)} = x.id AND r.refund_date <= ${asOf}
        AND (r.void_entry_id IS NULL OR rv.entry_date > ${asOf})), 0)`;
  const [payments] = (await db.execute(sql`
    SELECT x.customer_id AS customerId, c.name AS name, SUM(${amount} - COALESCE((
        SELECT SUM(pa.${used}) FROM payment_allocations pa
        WHERE pa.payment_id = x.id AND pa.applied_date <= ${asOf}), 0) - ${refundedAsOf("payment_id")}) AS credit
      FROM customer_payments x
      JOIN customers c ON c.id = x.customer_id
      LEFT JOIN journal_entries xv ON xv.id = x.void_entry_id
     WHERE x.company_id = ${companyId} AND x.payment_date <= ${asOf}
       AND (x.void_entry_id IS NULL OR xv.entry_date > ${asOf}) ${byCustomer}
     GROUP BY x.customer_id, c.name`)) as unknown as [Array<{ customerId: number; name: string; credit: string }>];
  const [notes] = (await db.execute(sql`
    SELECT x.customer_id AS customerId, c.name AS name, SUM(${noteTotal} - COALESCE((
        SELECT SUM(ca.${used}) FROM credit_note_allocations ca
        WHERE ca.credit_note_id = x.id AND ca.applied_date <= ${asOf}), 0) - ${refundedAsOf("credit_note_id")}) AS credit
      FROM credit_notes x
      JOIN customers c ON c.id = x.customer_id
      LEFT JOIN journal_entries xv ON xv.id = x.void_entry_id
     WHERE x.company_id = ${companyId} AND x.credit_note_number IS NOT NULL AND x.issue_date <= ${asOf}
       AND (x.void_entry_id IS NULL OR xv.entry_date > ${asOf}) ${byCustomer}
     GROUP BY x.customer_id, c.name`)) as unknown as [Array<{ customerId: number; name: string; credit: string }>];
  const out = new Map<number, { customerId: number; name: string; credit: Decimal }>();
  for (const r of [...payments, ...notes]) {
    const id = Number(r.customerId);
    const prev = out.get(id);
    out.set(id, { customerId: id, name: r.name, credit: (prev?.credit ?? money(0)).plus(r.credit ?? 0) });
  }
  return [...out.values()];
}
