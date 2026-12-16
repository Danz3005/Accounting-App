import { and, asc, desc, eq, like, or, type SQL } from "drizzle-orm";
import { countAll, dateWithin, likePattern, type ListWindow } from "@/lib/list-query";
import { alias } from "drizzle-orm/mysql-core";
import type Decimal from "decimal.js";
import { z } from "zod";
import type { Executor } from "@/db";
import { companies, items, locations, stockTransferLines, stockTransfers } from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { money, toDbAmount } from "@/lib/money";
import { docNumber } from "./costing";
import { assertActiveLocation } from "./locations";
import { lockInventory } from "./module";
import { assertOpenPeriod, formatQty, insertMoves, loadStockItems, stockAt } from "./moves";

// Transfers move quantity between locations. Value is tracked per item
// across all locations, so nothing changes in the ledger.

const transferInput = z
  .object({
    fromLocationId: z.coerce.number({ message: "Choose where from" }).int().positive("Choose where from"),
    toLocationId: z.coerce.number({ message: "Choose where to" }).int().positive("Choose where to"),
    transferDate: z.string().refine(isIsoDate, "Enter a valid date"),
    notes: z.string().trim().max(500).nullish(),
    lines: z
      .array(
        z.object({
          itemId: z.coerce.number().int().nonnegative().nullish(),
          quantity: z.union([z.string(), z.number()]).nullish(),
        }),
      )
      .max(500),
  })
  .refine((v) => v.fromLocationId !== v.toLocationId, { message: "Choose two different locations" });
export type TransferInput = z.input<typeof transferInput>;

export async function postTransfer(db: Executor, companyId: number, input: TransferInput) {
  const parsed = transferInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const d = parsed.data;
  const lineErrors: Record<number, string> = {};
  const lines: Array<{ itemId: number; quantity: Decimal; row: number }> = [];
  d.lines.forEach((l, i) => {
    if (!l.itemId && !String(l.quantity ?? "").trim()) return;
    const quantity = parseQuantityLike(l.quantity);
    if (!l.itemId) lineErrors[i] = "Choose an item";
    else if (!quantity || quantity.lte(0)) lineErrors[i] = "Quantity must be a positive number";
    else lines.push({ itemId: l.itemId, quantity, row: i });
  });
  if (Object.keys(lineErrors).length) throw new LedgerError("VALIDATION", "Some lines are invalid.", { lineErrors });
  if (lines.length === 0) throw new LedgerError("VALIDATION", "Add at least one item.");

  const id = await runTx(db, async (tx) => {
    const company = await lockInventory(tx, companyId);
    const from = await assertActiveLocation(tx, companyId, d.fromLocationId);
    await assertActiveLocation(tx, companyId, d.toLocationId);
    await assertOpenPeriod(tx, companyId, d.transferDate);
    const itemsById = await loadStockItems(
      tx,
      companyId,
      lines.map((l) => l.itemId),
    );
    const available = await stockAt(
      tx,
      d.fromLocationId,
      lines.map((l) => l.itemId),
    );
    for (const l of lines) {
      const left = available.get(l.itemId)!.minus(l.quantity);
      if (left.lt(0)) {
        const item = itemsById.get(l.itemId)!;
        lineErrors[l.row] = `Only ${formatQty(available.get(l.itemId)!)} ${item.unit} of ${item.name} at ${from.name}`;
      }
      available.set(l.itemId, left);
    }
    if (Object.keys(lineErrors).length) {
      throw new LedgerError("INSUFFICIENT_STOCK", "Not enough stock for some lines.", { lineErrors });
    }

    const transferNumber = company.nextTransferNumber;
    const [{ id }] = await tx
      .insert(stockTransfers)
      .values({
        companyId,
        transferNumber,
        fromLocationId: d.fromLocationId,
        toLocationId: d.toLocationId,
        transferDate: d.transferDate,
        notes: d.notes || null,
        createdBy: currentActor()?.userId ?? null,
      })
      .$returningId();
    await tx
      .insert(stockTransferLines)
      .values(lines.map((l, i) => ({ transferId: id, lineNo: i + 1, itemId: l.itemId, quantity: toDbAmount(l.quantity) })));
    await insertMoves(
      tx,
      companyId,
      d.transferDate,
      // In before out: moving all of an item's stock out first would leave it
      // briefly with no quantity but its value, which the trigger refuses.
      lines.flatMap((l) => [
        { itemId: l.itemId, locationId: d.toLocationId, quantity: l.quantity, value: money(0), kind: "transfer_in" as const, transferId: id },
        { itemId: l.itemId, locationId: d.fromLocationId, quantity: l.quantity.neg(), value: money(0), kind: "transfer_out" as const, transferId: id },
      ]),
    );
    await tx
      .update(companies)
      .set({ nextTransferNumber: transferNumber + 1 })
      .where(eq(companies.id, companyId));
    await writeAudit(tx, {
      companyId,
      entityType: "stock_transfer",
      entityId: id,
      action: "post",
      details: { transferNumber, from: d.fromLocationId, to: d.toLocationId, lines: lines.length },
    });
    return id;
  });
  return getTransfer(db, companyId, id);
}

const fromLoc = alias(locations, "from_loc");
const toLoc = alias(locations, "to_loc");

export async function getTransfer(db: Executor, companyId: number, id: number) {
  const [r] = await db
    .select({ t: stockTransfers, fromName: fromLoc.name, toName: toLoc.name })
    .from(stockTransfers)
    .innerJoin(fromLoc, eq(fromLoc.id, stockTransfers.fromLocationId))
    .innerJoin(toLoc, eq(toLoc.id, stockTransfers.toLocationId))
    .where(and(eq(stockTransfers.companyId, companyId), eq(stockTransfers.id, id)));
  if (!r) throw new LedgerError("NOT_FOUND", `Stock transfer ${id} not found.`);
  const lines = await db
    .select({
      id: stockTransferLines.id,
      lineNo: stockTransferLines.lineNo,
      itemId: stockTransferLines.itemId,
      itemName: items.name,
      sku: items.sku,
      unit: items.unit,
      quantity: stockTransferLines.quantity,
    })
    .from(stockTransferLines)
    .innerJoin(items, eq(items.id, stockTransferLines.itemId))
    .where(eq(stockTransferLines.transferId, id))
    .orderBy(asc(stockTransferLines.lineNo));
  return { ...r.t, label: docNumber("TRF", r.t.transferNumber), fromName: r.fromName, toName: r.toName, lines };
}

export interface TransferListOptions extends Omit<ListWindow, "limit" | "offset"> {
  /** Transfer number (TRF-0001) or notes. */
  search?: string;
}

function listTransfersConds(companyId: number, opts: TransferListOptions): SQL[] {
  const conds: SQL[] = [eq(stockTransfers.companyId, companyId), ...dateWithin(stockTransfers.transferDate, opts)];
  const search = opts.search?.trim();
  if (search) {
    const n = Number(search.replace(/^trf-?/i, ""));
    const byNumber = Number.isSafeInteger(n) && n > 0 ? [eq(stockTransfers.transferNumber, n)] : [];
    conds.push(or(like(stockTransfers.notes, likePattern(search)), ...byNumber)!);
  }
  return conds;
}

/** How many rows listTransfers would return with no limit. */
export async function countTransfers(db: Executor, companyId: number, opts: TransferListOptions = {}): Promise<number> {
  const [row] = await db
    .select({ n: countAll })
    .from(stockTransfers)
    .where(and(...listTransfersConds(companyId, opts)));
  return Number(row.n);
}

export async function listTransfers(db: Executor, companyId: number, opts: TransferListOptions & ListWindow = {}) {
  const rows = await db
    .select({
      id: stockTransfers.id,
      transferNumber: stockTransfers.transferNumber,
      transferDate: stockTransfers.transferDate,
      notes: stockTransfers.notes,
      fromName: fromLoc.name,
      toName: toLoc.name,
    })
    .from(stockTransfers)
    .innerJoin(fromLoc, eq(fromLoc.id, stockTransfers.fromLocationId))
    .innerJoin(toLoc, eq(toLoc.id, stockTransfers.toLocationId))
    .where(and(...listTransfersConds(companyId, opts)))
    .orderBy(desc(stockTransfers.transferDate), desc(stockTransfers.id))
    .limit(opts.limit ?? 500)
    .offset(opts.offset ?? 0);
  return rows.map((r) => ({ ...r, label: docNumber("TRF", r.transferNumber) }));
}
