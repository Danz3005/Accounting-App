import { and, eq, gt, inArray } from "drizzle-orm";
import type Decimal from "decimal.js";
import type { Tx } from "@/db";
import { items, itemStock, stockMoves, type Item, type StockMoveKind } from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { currentActor } from "@/lib/ledger/audit";
import { LedgerError } from "@/lib/ledger/errors";
import { findPeriodForDate } from "@/lib/ledger/periods";
import { money, toDbAmount } from "@/lib/money";

export interface MoveInput {
  itemId: number;
  locationId: number;
  quantity: Decimal;
  value: Decimal;
  kind: StockMoveKind;
  receiptId?: number;
  invoiceId?: number;
  adjustmentId?: number;
  transferId?: number;
  creditNoteId?: number;
  supplierCreditId?: number;
  journalEntryId?: number | null;
}

/** Inserts stock moves. The database trigger applies them to the cached stock levels. */
export async function insertMoves(tx: Tx, companyId: number, date: string, moves: MoveInput[]) {
  if (moves.length === 0) return;
  await tx.insert(stockMoves).values(
    moves.map((m) => ({
      companyId,
      itemId: m.itemId,
      locationId: m.locationId,
      moveDate: date,
      kind: m.kind,
      quantity: toDbAmount(m.quantity),
      value: toDbAmount(m.value),
      receiptId: m.receiptId ?? null,
      invoiceId: m.invoiceId ?? null,
      adjustmentId: m.adjustmentId ?? null,
      transferId: m.transferId ?? null,
      creditNoteId: m.creditNoteId ?? null,
      supplierCreditId: m.supplierCreditId ?? null,
      journalEntryId: m.journalEntryId ?? null,
      createdBy: currentActor()?.userId ?? null,
    })),
  );
}

/** Stocked, active items of this company, keyed by id. */
export async function loadStockItems(tx: Tx, companyId: number, itemIds: number[]): Promise<Map<number, Item>> {
  const ids = [...new Set(itemIds)];
  const rows = ids.length
    ? await tx
        .select()
        .from(items)
        .where(and(eq(items.companyId, companyId), inArray(items.id, ids)))
        .for("update")
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of ids) {
    const item = byId.get(id);
    if (!item) throw new LedgerError("VALIDATION", `Item ${id} does not exist in this company.`);
    if (!item.trackStock) throw new LedgerError("VALIDATION", `${item.name} does not track stock.`);
    if (!item.isActive) throw new LedgerError("VALIDATION", `${item.name} is inactive.`);
  }
  return byId;
}

/** Quantity of each item at one location. */
export async function stockAt(tx: Tx, locationId: number, itemIds: number[]): Promise<Map<number, Decimal>> {
  const ids = [...new Set(itemIds)];
  const rows = ids.length
    ? await tx
        .select()
        .from(itemStock)
        .where(and(eq(itemStock.locationId, locationId), inArray(itemStock.itemId, ids)))
        .for("update")
    : [];
  const map = new Map<number, Decimal>(ids.map((id) => [id, money(0)]));
  for (const r of rows) map.set(r.itemId, money(r.quantity));
  return map;
}

/**
 * Tracks running quantity and value per item while a document's lines are
 * costed one by one (the same item may appear on several lines).
 */
export class StockLedger {
  private qty = new Map<number, Decimal>();
  private value = new Map<number, Decimal>();
  constructor(itemsById: Map<number, Item>) {
    for (const [id, item] of itemsById) {
      this.qty.set(id, money(item.quantityOnHand));
      this.value.set(id, money(item.inventoryValue));
    }
  }
  onHand(itemId: number) {
    return this.qty.get(itemId) ?? money(0);
  }
  valueOf(itemId: number) {
    return this.value.get(itemId) ?? money(0);
  }
  apply(itemId: number, quantity: Decimal, value: Decimal) {
    this.qty.set(itemId, this.onHand(itemId).plus(quantity));
    this.value.set(itemId, this.valueOf(itemId).plus(value));
  }
}

/**
 * A document's stock can be taken back out at exactly the value it came in
 * at only while none of its items has moved since (otherwise the averages
 * would no longer be exact). Refuses if any item has a later move.
 */
export async function assertUntouchedSince(
  tx: Tx,
  own: Array<{ id: number; itemId: number }>,
  message: (itemName: string) => string,
) {
  if (own.length === 0) return;
  const lastOwn = Math.max(...own.map((m) => m.id));
  const [later] = await tx
    .select({ name: items.name })
    .from(stockMoves)
    .innerJoin(items, eq(items.id, stockMoves.itemId))
    .where(and(inArray(stockMoves.itemId, [...new Set(own.map((m) => m.itemId))]), gt(stockMoves.id, lastOwn)))
    .limit(1);
  if (later) throw new LedgerError("VALIDATION", message(later.name));
}

/** Stock documents need an open fiscal period, even those that post no journal entry. */
export async function assertOpenPeriod(tx: Tx, companyId: number, date: string) {
  if (!isIsoDate(date)) throw new LedgerError("VALIDATION", "Enter a valid date.");
  const period = await findPeriodForDate(tx, companyId, date);
  if (!period) throw new LedgerError("PERIOD_CLOSED", `No fiscal period covers ${date}. Create one first.`);
  if (period.status !== "open") throw new LedgerError("PERIOD_CLOSED", `The period ${period.name} is closed.`);
}

export function formatQty(q: Decimal | string): string {
  const d = money(q);
  return d.toFixed(Math.max(0, d.decimalPlaces()));
}
