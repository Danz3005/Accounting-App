import { and, asc, eq, isNotNull, lte, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import type Decimal from "decimal.js";
import type { Executor } from "@/db";
import { companies, customers, invoices, journalEntries } from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { accountNet } from "@/lib/inventory/module";
import { LedgerError } from "@/lib/ledger/errors";
import { money, sum, toDbAmount } from "@/lib/money";
import { formatInvoiceNumber } from "./calc";

// Aged receivables: what each customer owed on a given date, by how far past
// due. Rebuilt from history, so an earlier date gives the same answer it gave
// then: invoices voided later still count, payments made or voided later do
// not.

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
}

export interface AgedCustomer {
  customerId: number;
  name: string;
  buckets: Record<AgingBucket, string>;
  total: string;
  invoices: AgedInvoice[];
}

export interface AgedReceivables {
  asOf: string;
  customers: AgedCustomer[];
  totals: Record<AgingBucket, string>;
  total: string;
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

  // Paid on or before asOf by payments that were not voided by then.
  const paidAsOf = sql<string>`COALESCE((
    SELECT SUM(pa.amount) FROM payment_allocations pa
    JOIN customer_payments cp ON cp.id = pa.payment_id
    LEFT JOIN journal_entries pv ON pv.id = cp.void_entry_id
    WHERE pa.invoice_id = invoices.id AND cp.payment_date <= ${asOf}
      AND (cp.void_entry_id IS NULL OR pv.entry_date > ${asOf})), 0)`;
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
        paid: paidAsOf,
      })
      .from(invoices)
      .innerJoin(customers, eq(customers.id, invoices.customerId))
      .leftJoin(voidEntry, eq(voidEntry.id, invoices.voidEntryId))
      .where(and(...conds))
      .orderBy(asc(customers.name), asc(invoices.dueDate), asc(invoices.invoiceNumber)),
    db.select({ ar: companies.receivableAccountId }).from(companies).where(eq(companies.id, companyId)),
  ]);

  const byCustomer = new Map<number, { name: string; buckets: Record<AgingBucket, Decimal>; invoices: AgedInvoice[] }>();
  const totals = emptyBuckets();
  for (const r of rows) {
    const balance = money(r.total).minus(r.paid);
    if (balance.lte(0)) continue;
    const daysPastDue = daysBetween(r.dueDate, asOf);
    const bucket = agingBucket(daysPastDue);
    let c = byCustomer.get(r.customerId);
    if (!c) {
      c = { name: r.customerName, buckets: emptyBuckets(), invoices: [] };
      byCustomer.set(r.customerId, c);
    }
    c.buckets[bucket] = c.buckets[bucket].plus(balance);
    totals[bucket] = totals[bucket].plus(balance);
    c.invoices.push({
      id: r.id,
      label: formatInvoiceNumber(r.invoiceNumber),
      issueDate: r.issueDate,
      dueDate: r.dueDate,
      total: toDbAmount(money(r.total)),
      paid: toDbAmount(money(r.paid)),
      balance: toDbAmount(balance),
      daysPastDue: Math.max(0, daysPastDue),
      bucket,
    });
  }

  const total = sum(AGING_BUCKETS.map((b) => totals[b]));
  // The ledger check only makes sense for the whole company.
  const ledger =
    company?.ar && !opts.customerId ? money(await accountNet(db, companyId, company.ar, asOf)) : total;
  return {
    asOf,
    customers: [...byCustomer.entries()].map(([customerId, c]) => ({
      customerId,
      name: c.name,
      buckets: toStrings(c.buckets),
      total: toDbAmount(sum(AGING_BUCKETS.map((b) => c.buckets[b]))),
      invoices: c.invoices,
    })),
    totals: toStrings(totals),
    total: toDbAmount(total),
    ledgerBalance: toDbAmount(ledger),
    difference: toDbAmount(ledger.minus(total)),
    matches: ledger.eq(total),
  };
}
