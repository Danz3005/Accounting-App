import { and, asc, eq, isNotNull, lte, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import type Decimal from "decimal.js";
import type { Executor } from "@/db";
import { bills, companies, journalEntries, suppliers } from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { accountNet } from "@/lib/inventory/module";
import { AGING_BUCKETS, agingBucket, type AgingBucket } from "@/lib/invoicing/aging";
import { LedgerError } from "@/lib/ledger/errors";
import { money, sum, toDbAmount } from "@/lib/money";
import { formatBillNumber } from "./bills";

// Aged payables: what the company owed each supplier on a given date, by how
// far past due. Rebuilt from history like aged receivables: bills voided
// later still count, payments made or voided later do not. The total must
// equal the Accounts Payable balance on that date.

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const emptyBuckets = (): Record<AgingBucket, Decimal> =>
  Object.fromEntries(AGING_BUCKETS.map((b) => [b, money(0)])) as Record<AgingBucket, Decimal>;
const toStrings = (b: Record<AgingBucket, Decimal>) =>
  Object.fromEntries(AGING_BUCKETS.map((k) => [k, toDbAmount(b[k])])) as Record<AgingBucket, string>;

export interface AgedBill {
  id: number;
  label: string;
  supplierReference: string | null;
  billDate: string;
  dueDate: string;
  total: string;
  paid: string;
  balance: string;
  daysPastDue: number;
  bucket: AgingBucket;
}

export interface AgedSupplier {
  supplierId: number;
  name: string;
  buckets: Record<AgingBucket, string>;
  total: string;
  bills: AgedBill[];
}

export interface AgedPayables {
  asOf: string;
  suppliers: AgedSupplier[];
  totals: Record<AgingBucket, string>;
  total: string;
  /** Accounts Payable in the ledger on the same date (credit balance). */
  ledgerBalance: string;
  difference: string;
  matches: boolean;
}

export async function agedPayables(
  db: Executor,
  companyId: number,
  opts: { asOf: string; supplierId?: number },
): Promise<AgedPayables> {
  const { asOf } = opts;
  if (!isIsoDate(asOf)) throw new LedgerError("VALIDATION", "Enter a valid as-of date.");

  // Paid on or before asOf by payments that were not voided by then.
  const paidAsOf = sql<string>`COALESCE((
    SELECT SUM(spa.amount) FROM supplier_payment_allocations spa
    JOIN supplier_payments sp ON sp.id = spa.payment_id
    LEFT JOIN journal_entries pv ON pv.id = sp.void_entry_id
    WHERE spa.bill_id = bills.id AND sp.payment_date <= ${asOf}
      AND (sp.void_entry_id IS NULL OR pv.entry_date > ${asOf})), 0)`;
  const voidEntry = alias(journalEntries, "void_entry");

  const conds: SQL[] = [
    eq(bills.companyId, companyId),
    isNotNull(bills.billNumber), // posted at some point (drafts have none)
    lte(bills.billDate, asOf),
    sql`(${bills.voidEntryId} IS NULL OR ${voidEntry.entryDate} > ${asOf})`,
  ];
  if (opts.supplierId) conds.push(eq(bills.supplierId, opts.supplierId));

  const [rows, [company]] = await Promise.all([
    db
      .select({
        id: bills.id,
        billNumber: bills.billNumber,
        supplierReference: bills.supplierReference,
        supplierId: bills.supplierId,
        supplierName: suppliers.name,
        billDate: bills.billDate,
        dueDate: bills.dueDate,
        total: bills.total,
        paid: paidAsOf,
      })
      .from(bills)
      .innerJoin(suppliers, eq(suppliers.id, bills.supplierId))
      .leftJoin(voidEntry, eq(voidEntry.id, bills.voidEntryId))
      .where(and(...conds))
      .orderBy(asc(suppliers.name), asc(bills.dueDate), asc(bills.billNumber)),
    db.select({ ap: companies.payableAccountId }).from(companies).where(eq(companies.id, companyId)),
  ]);

  const bySupplier = new Map<number, { name: string; buckets: Record<AgingBucket, Decimal>; bills: AgedBill[] }>();
  const totals = emptyBuckets();
  for (const r of rows) {
    const balance = money(r.total).minus(r.paid);
    if (balance.lte(0)) continue;
    const daysPastDue = daysBetween(r.dueDate, asOf);
    const bucket = agingBucket(daysPastDue);
    let s = bySupplier.get(r.supplierId);
    if (!s) {
      s = { name: r.supplierName, buckets: emptyBuckets(), bills: [] };
      bySupplier.set(r.supplierId, s);
    }
    s.buckets[bucket] = s.buckets[bucket].plus(balance);
    totals[bucket] = totals[bucket].plus(balance);
    s.bills.push({
      id: r.id,
      label: formatBillNumber(r.billNumber),
      supplierReference: r.supplierReference,
      billDate: r.billDate,
      dueDate: r.dueDate,
      total: toDbAmount(money(r.total)),
      paid: toDbAmount(money(r.paid)),
      balance: toDbAmount(balance),
      daysPastDue: Math.max(0, daysPastDue),
      bucket,
    });
  }

  const total = sum(AGING_BUCKETS.map((b) => totals[b]));
  // The ledger check only makes sense for the whole company. AP is a liability: credits minus debits.
  const ledger =
    company?.ap && !opts.supplierId ? money(await accountNet(db, companyId, company.ap, asOf)).neg() : total;
  return {
    asOf,
    suppliers: [...bySupplier.entries()].map(([supplierId, s]) => ({
      supplierId,
      name: s.name,
      buckets: toStrings(s.buckets),
      total: toDbAmount(sum(AGING_BUCKETS.map((b) => s.buckets[b]))),
      bills: s.bills,
    })),
    totals: toStrings(totals),
    total: toDbAmount(total),
    ledgerBalance: toDbAmount(ledger),
    difference: toDbAmount(ledger.minus(total)),
    matches: ledger.eq(total),
  };
}
