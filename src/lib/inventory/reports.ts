import { and, asc, eq, sql } from "drizzle-orm";
import type { Executor } from "@/db";
import {
  companies,
  creditNotes,
  invoices,
  items,
  locations,
  stockAdjustments,
  stockMoves,
  stockReceipts,
  stockTransfers,
  supplierCredits,
} from "@/db/schema";
import { LedgerError } from "@/lib/ledger/errors";
import { isIsoDate } from "@/lib/dates";
import { money, toDbAmount } from "@/lib/money";
import { averageCost, docNumber } from "./costing";
import { accountNet } from "./module";

export interface ValuationRow {
  itemId: number;
  sku: string | null;
  name: string;
  unit: string;
  quantity: string;
  value: string;
  averageCost: string | null;
  byLocation: Record<number, string>;
  reorderLevel: string | null;
  low: boolean;
}

/**
 * Stock on hand per item (and per location) as of a date, rebuilt from the
 * stock moves, reconciled to the Inventory account's balance on that date.
 */
export async function inventoryValuation(db: Executor, companyId: number, opts: { asOf?: string } = {}) {
  if (opts.asOf && !isIsoDate(opts.asOf)) throw new LedgerError("VALIDATION", "Enter a valid as-of date.");
  const dateCond = opts.asOf ? [sql`${stockMoves.moveDate} <= ${opts.asOf}`] : [];
  const perLocation = await db
    .select({
      itemId: stockMoves.itemId,
      locationId: stockMoves.locationId,
      quantity: sql<string>`SUM(${stockMoves.quantity})`,
      value: sql<string>`SUM(${stockMoves.value})`,
    })
    .from(stockMoves)
    .where(and(eq(stockMoves.companyId, companyId), ...dateCond))
    .groupBy(stockMoves.itemId, stockMoves.locationId);
  const itemRows = await db
    .select()
    .from(items)
    .where(and(eq(items.companyId, companyId), eq(items.trackStock, true)))
    .orderBy(asc(items.name));
  const locs = await db
    .select({ id: locations.id, code: locations.code, name: locations.name, isActive: locations.isActive })
    .from(locations)
    .where(eq(locations.companyId, companyId))
    .orderBy(asc(locations.code));

  const totals = new Map<number, { q: ReturnType<typeof money>; v: ReturnType<typeof money>; loc: Record<number, string> }>();
  for (const r of perLocation) {
    const t = totals.get(r.itemId) ?? { q: money(0), v: money(0), loc: {} };
    t.q = t.q.plus(r.quantity);
    t.v = t.v.plus(r.value);
    t.loc[r.locationId] = toDbAmount(money(r.quantity));
    totals.set(r.itemId, t);
  }
  const rows: ValuationRow[] = itemRows
    .filter((i) => i.isActive || totals.has(i.id))
    .map((i) => {
      const t = totals.get(i.id) ?? { q: money(0), v: money(0), loc: {} };
      const avg = averageCost(t.q, t.v);
      return {
        itemId: i.id,
        sku: i.sku,
        name: i.name,
        unit: i.unit,
        quantity: toDbAmount(t.q),
        value: toDbAmount(t.v),
        averageCost: avg ? avg.toFixed(4) : null,
        byLocation: t.loc,
        reorderLevel: i.reorderLevel,
        low: i.reorderLevel !== null && t.q.lte(i.reorderLevel),
      };
    });
  const totalValue = rows.reduce((s, r) => s.plus(r.value), money(0));

  const [company] = await db
    .select({ inventoryAccountId: companies.inventoryAccountId })
    .from(companies)
    .where(eq(companies.id, companyId));
  const glBalance = company.inventoryAccountId
    ? await accountNet(db, companyId, company.inventoryAccountId, opts.asOf)
    : "0.0000";
  const difference = money(glBalance).minus(totalValue);
  return {
    rows,
    locations: locs,
    totalValue: toDbAmount(totalValue),
    glBalance,
    difference: toDbAmount(difference),
    reconciled: difference.isZero(),
  };
}

/** Every move of one item, oldest first, with the running quantity and value. */
export async function itemMovements(db: Executor, companyId: number, itemId: number) {
  const rows = await db
    .select({
      id: stockMoves.id,
      moveDate: stockMoves.moveDate,
      kind: stockMoves.kind,
      quantity: stockMoves.quantity,
      value: stockMoves.value,
      locationName: locations.name,
      journalEntryId: stockMoves.journalEntryId,
      receiptId: stockMoves.receiptId,
      receiptNumber: stockReceipts.receiptNumber,
      invoiceId: stockMoves.invoiceId,
      invoiceNumber: invoices.invoiceNumber,
      adjustmentId: stockMoves.adjustmentId,
      adjustmentNumber: stockAdjustments.adjustmentNumber,
      transferId: stockMoves.transferId,
      transferNumber: stockTransfers.transferNumber,
      creditNoteId: stockMoves.creditNoteId,
      creditNoteNumber: creditNotes.creditNoteNumber,
      supplierCreditId: stockMoves.supplierCreditId,
      supplierCreditNumber: supplierCredits.creditNumber,
    })
    .from(stockMoves)
    .innerJoin(locations, eq(locations.id, stockMoves.locationId))
    .leftJoin(stockReceipts, eq(stockReceipts.id, stockMoves.receiptId))
    .leftJoin(invoices, eq(invoices.id, stockMoves.invoiceId))
    .leftJoin(stockAdjustments, eq(stockAdjustments.id, stockMoves.adjustmentId))
    .leftJoin(stockTransfers, eq(stockTransfers.id, stockMoves.transferId))
    .leftJoin(creditNotes, eq(creditNotes.id, stockMoves.creditNoteId))
    .leftJoin(supplierCredits, eq(supplierCredits.id, stockMoves.supplierCreditId))
    .where(and(eq(stockMoves.companyId, companyId), eq(stockMoves.itemId, itemId)))
    .orderBy(asc(stockMoves.id));
  let q = money(0);
  let v = money(0);
  return rows.map((r) => {
    q = q.plus(r.quantity);
    v = v.plus(r.value);
    // A return names its credit note (a customer return also carries the invoice it came from).
    const doc = r.supplierCreditId
      ? { label: docNumber("SCN", r.supplierCreditNumber), href: `/supplier-credits/${r.supplierCreditId}` }
      : r.creditNoteId
        ? { label: docNumber("CN", r.creditNoteNumber), href: `/credit-notes/${r.creditNoteId}` }
        : r.receiptId
          ? { label: docNumber("RCV", r.receiptNumber), href: `/inventory/receipts/${r.receiptId}` }
          : r.invoiceId
            ? { label: docNumber("INV", r.invoiceNumber), href: `/invoices/${r.invoiceId}` }
            : r.adjustmentId
              ? { label: docNumber("ADJ", r.adjustmentNumber), href: `/inventory/adjustments/${r.adjustmentId}` }
              : { label: docNumber("TRF", r.transferNumber), href: `/inventory/transfers/${r.transferId}` };
    return { ...r, doc, runningQuantity: toDbAmount(q), runningValue: toDbAmount(v) };
  });
}

/** For the dashboard and the inventory page header. */
export async function inventorySummary(db: Executor, companyId: number) {
  const [row] = await db
    .select({
      value: sql<string>`COALESCE(SUM(${items.inventoryValue}), 0)`,
      tracked: sql<string>`COUNT(*)`,
      low: sql<string>`COALESCE(SUM(${items.reorderLevel} IS NOT NULL AND ${items.quantityOnHand} <= ${items.reorderLevel}), 0)`,
    })
    .from(items)
    .where(and(eq(items.companyId, companyId), eq(items.trackStock, true), eq(items.isActive, true)));
  const [company] = await db
    .select({ inventoryAccountId: companies.inventoryAccountId })
    .from(companies)
    .where(eq(companies.id, companyId));
  const glBalance = company.inventoryAccountId ? await accountNet(db, companyId, company.inventoryAccountId) : "0.0000";
  const [all] = await db
    .select({ value: sql<string>`COALESCE(SUM(${items.inventoryValue}), 0)` })
    .from(items)
    .where(eq(items.companyId, companyId));
  return {
    value: toDbAmount(money(row.value)),
    trackedItems: Number(row.tracked),
    lowStock: Number(row.low),
    glBalance,
    reconciled: money(glBalance).eq(all.value),
  };
}

/** The stock receipt or adjustment a journal entry was posted for, if any. */
export async function findStockDocumentForEntry(db: Executor, companyId: number, entryId: number) {
  const [receipt] = await db
    .select({ id: stockReceipts.id, n: stockReceipts.receiptNumber, status: stockReceipts.status })
    .from(stockReceipts)
    .where(
      and(
        eq(stockReceipts.companyId, companyId),
        sql`(${stockReceipts.journalEntryId} = ${entryId} OR ${stockReceipts.voidEntryId} = ${entryId})`,
      ),
    );
  if (receipt) {
    return {
      label: `stock receipt ${docNumber("RCV", receipt.n)}`,
      href: `/inventory/receipts/${receipt.id}`,
      hint: receipt.status === "posted" ? "To cancel it, void the receipt." : null,
    };
  }
  const [adj] = await db
    .select({ id: stockAdjustments.id, n: stockAdjustments.adjustmentNumber })
    .from(stockAdjustments)
    .where(and(eq(stockAdjustments.companyId, companyId), eq(stockAdjustments.journalEntryId, entryId)));
  if (adj) {
    return {
      label: `stock adjustment ${docNumber("ADJ", adj.n)}`,
      href: `/inventory/adjustments/${adj.id}`,
      hint: "To correct it, post another adjustment.",
    };
  }
  return null;
}
