import { and, asc, desc, eq, inArray, like, or, type SQL } from "drizzle-orm";
import { countAll, dateWithin, likePattern, type ListWindow } from "@/lib/list-query";
import type Decimal from "decimal.js";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  companies,
  items,
  itemStock,
  journalEntries,
  locations,
  stockAdjustmentLines,
  stockAdjustments,
  stockReceiptLines,
  stockReceipts,
  type AdjustmentKind,
} from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { createEntry } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { money, sum, toDbAmount } from "@/lib/money";
import { averageCost, costIn, costOut, docNumber } from "./costing";
import { assertActiveLocation } from "./locations";
import { lockInventory } from "./module";
import { assertOpenPeriod, formatQty, insertMoves, loadStockItems, StockLedger, stockAt } from "./moves";

// Stock adjustments: damage, shrinkage, found stock, stock counts and
// opening stock. Posted when saved; a mistake is fixed by another
// adjustment. The net value change posts against the offset account:
//   increase: Dr Inventory / Cr offset     decrease: Dr offset / Cr Inventory

interface CoreLine {
  itemId: number;
  quantity: Decimal;
  unitCost: Decimal | null;
  expected?: Decimal;
  counted?: Decimal;
}

interface CoreHeader {
  kind: AdjustmentKind;
  locationId: number;
  date: string;
  reason: string;
  /** null: opening stock already recorded in the ledger (no entry posted). */
  offsetAccountId: number | null;
}

/** Unit cost for stock added without one: the current average, else the last receipt cost, else zero. */
async function fallbackUnitCost(tx: Tx, itemId: number, ledger: StockLedger): Promise<Decimal> {
  const avg = averageCost(ledger.onHand(itemId), ledger.valueOf(itemId));
  if (avg) return avg;
  const [last] = await tx
    .select({ unitCost: stockReceiptLines.unitCost })
    .from(stockReceiptLines)
    .innerJoin(stockReceipts, eq(stockReceipts.id, stockReceiptLines.receiptId))
    .where(and(eq(stockReceiptLines.itemId, itemId), eq(stockReceipts.status, "posted")))
    .orderBy(desc(stockReceipts.receiptDate), desc(stockReceiptLines.id))
    .limit(1);
  return money(last?.unitCost ?? 0);
}

async function assertOffsetAccount(tx: Tx, companyId: number, accountId: number, inventoryAccountId: number) {
  const [a] = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.id, accountId)));
  if (!a) throw new LedgerError("ACCOUNT_INVALID", "Choose the account to post the difference to.");
  if (!a.isPostable || !a.isActive || a.isControl || a.id === inventoryAccountId) {
    throw new LedgerError("ACCOUNT_INVALID", `${a.code} ${a.name} can't be used as the adjustment account.`);
  }
}

async function postAdjustmentWithin(tx: Tx, companyId: number, header: CoreHeader, input: CoreLine[]) {
  const company = await lockInventory(tx, companyId);
  const location = await assertActiveLocation(tx, companyId, header.locationId);
  await assertOpenPeriod(tx, companyId, header.date);
  if (input.length === 0) throw new LedgerError("VALIDATION", "Add at least one item.");
  if (header.offsetAccountId === null) {
    if (header.kind !== "opening" || input.some((l) => l.quantity.lte(0))) {
      throw new LedgerError("VALIDATION", "Only opening stock that is already in the ledger can skip the journal entry.");
    }
  } else {
    await assertOffsetAccount(tx, companyId, header.offsetAccountId, company.inventoryAccountId);
  }

  const itemsById = await loadStockItems(
    tx,
    companyId,
    input.map((l) => l.itemId),
  );
  const atLocation = await stockAt(
    tx,
    header.locationId,
    input.map((l) => l.itemId),
  );
  const ledger = new StockLedger(itemsById);
  const lineErrors: Record<number, string> = {};
  const lines: Array<CoreLine & { value: Decimal }> = [];
  for (const [i, l] of input.entries()) {
    const item = itemsById.get(l.itemId)!;
    let value: Decimal;
    if (l.quantity.gt(0)) {
      value = costIn(l.quantity, l.unitCost ?? (await fallbackUnitCost(tx, l.itemId, ledger)));
    } else {
      const out = l.quantity.neg();
      const here = atLocation.get(l.itemId)!;
      if (out.gt(here)) {
        lineErrors[i] = `Only ${formatQty(here)} ${item.unit} of ${item.name} at ${location.name}`;
        continue;
      }
      value = costOut(ledger.onHand(l.itemId), ledger.valueOf(l.itemId), out).neg();
    }
    ledger.apply(l.itemId, l.quantity, value);
    atLocation.set(l.itemId, atLocation.get(l.itemId)!.plus(l.quantity));
    lines.push({ ...l, value });
  }
  if (Object.keys(lineErrors).length) {
    throw new LedgerError("INSUFFICIENT_STOCK", "Not enough stock for some lines.", { lineErrors });
  }

  const net = sum(lines.map((l) => l.value));
  const adjustmentNumber = company.nextAdjustmentNumber;
  const label = docNumber("ADJ", adjustmentNumber);
  const [{ id }] = await tx
    .insert(stockAdjustments)
    .values({
      companyId,
      adjustmentNumber,
      kind: header.kind,
      locationId: header.locationId,
      adjustmentDate: header.date,
      reason: header.reason,
      offsetAccountId: header.offsetAccountId,
      valueChange: toDbAmount(net),
      createdBy: currentActor()?.userId ?? null,
    })
    .$returningId();
  await tx.insert(stockAdjustmentLines).values(
    lines.map((l, i) => ({
      adjustmentId: id,
      lineNo: i + 1,
      itemId: l.itemId,
      quantity: toDbAmount(l.quantity),
      value: toDbAmount(l.value),
      expectedQuantity: l.expected ? toDbAmount(l.expected) : null,
      countedQuantity: l.counted ? toDbAmount(l.counted) : null,
    })),
  );

  let journalEntryId: number | null = null;
  if (header.offsetAccountId !== null && !net.isZero()) {
    const amount = toDbAmount(net.abs());
    const inv = { accountId: company.inventoryAccountId, memo: label };
    const off = { accountId: header.offsetAccountId, memo: header.reason.slice(0, 500) };
    const what = header.kind === "count" ? "Stock count" : header.kind === "opening" ? "Opening stock" : "Stock adjustment";
    const entry = await createEntry(
      tx,
      companyId,
      {
        date: header.date,
        description: `${what} ${label} at ${location.name}: ${header.reason}`.slice(0, 500),
        reference: label,
        lines: net.gt(0)
          ? [
              { ...inv, debit: amount },
              { ...off, credit: amount },
            ]
          : [
              { ...off, debit: amount },
              { ...inv, credit: amount },
            ],
      },
      { post: true, allowControl: true },
    );
    journalEntryId = entry.id;
  }
  await insertMoves(
    tx,
    companyId,
    header.date,
    lines.map((l) => ({
      itemId: l.itemId,
      locationId: header.locationId,
      quantity: l.quantity,
      value: l.value,
      kind: "adjustment",
      adjustmentId: id,
      journalEntryId,
    })),
  );
  if (journalEntryId) await tx.update(stockAdjustments).set({ journalEntryId }).where(eq(stockAdjustments.id, id));
  await tx
    .update(companies)
    .set({ nextAdjustmentNumber: adjustmentNumber + 1 })
    .where(eq(companies.id, companyId));
  await writeAudit(tx, {
    companyId,
    entityType: "stock_adjustment",
    entityId: id,
    action: "post",
    details: { adjustmentNumber, kind: header.kind, valueChange: toDbAmount(net), journalEntryId },
  });
  return id;
}

// ---------------------------------------------------------------------------
// Manual adjustments and opening stock
// ---------------------------------------------------------------------------

const adjustmentInput = z.object({
  kind: z.enum(["adjustment", "opening"]).default("adjustment"),
  locationId: z.coerce.number({ message: "Choose a location" }).int().positive("Choose a location"),
  adjustmentDate: z.string().refine(isIsoDate, "Enter a valid date"),
  reason: z.string().trim().min(1, "Give a reason").max(500),
  offsetAccountId: z.coerce.number().int().positive().nullable(),
  lines: z
    .array(
      z.object({
        itemId: z.coerce.number().int().nonnegative().nullish(),
        quantity: z.union([z.string(), z.number()]).nullish(),
        unitCost: z.union([z.string(), z.number()]).nullish(),
      }),
    )
    .max(500),
});
export type AdjustmentInput = z.input<typeof adjustmentInput>;

/** Parses a signed quantity such as "-3" or "2.5". */
function parseSigned(text: string | number | null | undefined): Decimal | null {
  const t = String(text ?? "").trim();
  const negative = t.startsWith("-");
  const q = parseQuantityLike(negative ? t.slice(1) : t.replace(/^\+/, ""));
  if (!q || q.isZero()) return null;
  return negative ? q.neg() : q;
}

export async function postAdjustment(db: Executor, companyId: number, input: AdjustmentInput) {
  const parsed = adjustmentInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const d = parsed.data;
  const lineErrors: Record<number, string> = {};
  const lines: CoreLine[] = [];
  d.lines.forEach((l, i) => {
    const blank = !l.itemId && !String(l.quantity ?? "").trim() && !String(l.unitCost ?? "").trim();
    if (blank) return;
    const quantity = parseSigned(l.quantity);
    const costText = String(l.unitCost ?? "").trim();
    const unitCost = costText === "" ? null : parseQuantityLike(costText);
    if (!l.itemId) lineErrors[i] = "Choose an item";
    else if (!quantity) lineErrors[i] = "Enter the change, e.g. -2 to remove or 5 to add";
    else if (costText !== "" && !unitCost) lineErrors[i] = "Unit cost must be a number of zero or more";
    else lines.push({ itemId: l.itemId, quantity, unitCost: quantity.gt(0) ? unitCost : null });
  });
  if (Object.keys(lineErrors).length) throw new LedgerError("VALIDATION", "Some lines are invalid.", { lineErrors });
  const id = await runTx(db, (tx) =>
    postAdjustmentWithin(
      tx,
      companyId,
      { kind: d.kind, locationId: d.locationId, date: d.adjustmentDate, reason: d.reason, offsetAccountId: d.offsetAccountId },
      lines,
    ),
  );
  return getAdjustment(db, companyId, id);
}

// ---------------------------------------------------------------------------
// Stock count ("tally up"): counted quantities in, differences posted
// ---------------------------------------------------------------------------

export interface StockCountInput {
  locationId: number;
  date: string;
  reason?: string;
  counts: Array<{ itemId: number; counted: string | number | null | undefined }>;
}

export async function postStockCount(db: Executor, companyId: number, input: StockCountInput) {
  const counts: Array<{ itemId: number; counted: Decimal }> = [];
  const lineErrors: Record<number, string> = {};
  input.counts.forEach((c, i) => {
    if (String(c.counted ?? "").trim() === "") return; // not counted: left as is
    const counted = parseQuantityLike(c.counted);
    if (!counted) lineErrors[i] = "Enter the counted quantity (zero or more)";
    else counts.push({ itemId: c.itemId, counted });
  });
  if (Object.keys(lineErrors).length) throw new LedgerError("VALIDATION", "Some counts are invalid.", { lineErrors });
  if (counts.length === 0) throw new LedgerError("VALIDATION", "Enter at least one counted quantity.");

  const id = await runTx(db, async (tx) => {
    const company = await lockInventory(tx, companyId);
    const expected = await stockAt(
      tx,
      input.locationId,
      counts.map((c) => c.itemId),
    );
    const lines: CoreLine[] = counts
      .map((c) => ({ ...c, expected: expected.get(c.itemId)! }))
      .filter((c) => !c.counted.eq(c.expected))
      .map((c) => ({
        itemId: c.itemId,
        quantity: c.counted.minus(c.expected),
        unitCost: null,
        expected: c.expected,
        counted: c.counted,
      }));
    if (lines.length === 0) {
      throw new LedgerError("VALIDATION", "Every count matches the records. Nothing to adjust.");
    }
    return postAdjustmentWithin(
      tx,
      companyId,
      {
        kind: "count",
        locationId: input.locationId,
        date: input.date,
        reason: input.reason?.trim() || "Stock count",
        offsetAccountId: company.adjustmentAccountId,
      },
      lines,
    );
  });
  return getAdjustment(db, companyId, id);
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export async function getAdjustment(db: Executor, companyId: number, id: number) {
  const [r] = await db
    .select({ adj: stockAdjustments, locationName: locations.name })
    .from(stockAdjustments)
    .innerJoin(locations, eq(locations.id, stockAdjustments.locationId))
    .where(and(eq(stockAdjustments.companyId, companyId), eq(stockAdjustments.id, id)));
  if (!r) throw new LedgerError("NOT_FOUND", `Stock adjustment ${id} not found.`);
  const lines = await db
    .select({
      id: stockAdjustmentLines.id,
      lineNo: stockAdjustmentLines.lineNo,
      itemId: stockAdjustmentLines.itemId,
      itemName: items.name,
      sku: items.sku,
      unit: items.unit,
      quantity: stockAdjustmentLines.quantity,
      value: stockAdjustmentLines.value,
      expectedQuantity: stockAdjustmentLines.expectedQuantity,
      countedQuantity: stockAdjustmentLines.countedQuantity,
    })
    .from(stockAdjustmentLines)
    .innerJoin(items, eq(items.id, stockAdjustmentLines.itemId))
    .where(eq(stockAdjustmentLines.adjustmentId, id))
    .orderBy(asc(stockAdjustmentLines.lineNo));
  const [offset] = r.adj.offsetAccountId
    ? await db
        .select({ id: accounts.id, code: accounts.code, name: accounts.name })
        .from(accounts)
        .where(eq(accounts.id, r.adj.offsetAccountId))
    : [];
  const [entry] = r.adj.journalEntryId
    ? await db
        .select({ id: journalEntries.id, entryNumber: journalEntries.entryNumber })
        .from(journalEntries)
        .where(eq(journalEntries.id, r.adj.journalEntryId))
    : [];
  return {
    ...r.adj,
    label: docNumber("ADJ", r.adj.adjustmentNumber),
    locationName: r.locationName,
    offsetAccount: offset ?? null,
    journalEntry: entry ?? null,
    lines,
  };
}

export interface AdjustmentListOptions extends Omit<ListWindow, "limit" | "offset"> {
  /** Adjustment number (ADJ-0001) or reason. */
  search?: string;
}

function listAdjustmentsConds(companyId: number, opts: AdjustmentListOptions): SQL[] {
  const conds: SQL[] = [eq(stockAdjustments.companyId, companyId), ...dateWithin(stockAdjustments.adjustmentDate, opts)];
  const search = opts.search?.trim();
  if (search) {
    const n = Number(search.replace(/^adj-?/i, ""));
    const byNumber = Number.isSafeInteger(n) && n > 0 ? [eq(stockAdjustments.adjustmentNumber, n)] : [];
    conds.push(or(like(stockAdjustments.reason, likePattern(search)), ...byNumber)!);
  }
  return conds;
}

/** How many rows listAdjustments would return with no limit. */
export async function countAdjustments(db: Executor, companyId: number, opts: AdjustmentListOptions = {}): Promise<number> {
  const [row] = await db
    .select({ n: countAll })
    .from(stockAdjustments)
    .where(and(...listAdjustmentsConds(companyId, opts)));
  return Number(row.n);
}

export async function listAdjustments(db: Executor, companyId: number, opts: AdjustmentListOptions & ListWindow = {}) {
  const rows = await db
    .select({
      id: stockAdjustments.id,
      adjustmentNumber: stockAdjustments.adjustmentNumber,
      kind: stockAdjustments.kind,
      adjustmentDate: stockAdjustments.adjustmentDate,
      reason: stockAdjustments.reason,
      valueChange: stockAdjustments.valueChange,
      locationName: locations.name,
    })
    .from(stockAdjustments)
    .innerJoin(locations, eq(locations.id, stockAdjustments.locationId))
    .where(and(...listAdjustmentsConds(companyId, opts)))
    .orderBy(desc(stockAdjustments.adjustmentDate), desc(stockAdjustments.id))
    .limit(opts.limit ?? 500)
    .offset(opts.offset ?? 0);
  return rows.map((r) => ({ ...r, label: docNumber("ADJ", r.adjustmentNumber) }));
}

/** Expected quantities for a count sheet: every active stocked item, with its quantity at the location. */
export async function countSheet(db: Executor, companyId: number, locationId: number) {
  const tracked = await db
    .select({ id: items.id, sku: items.sku, name: items.name, unit: items.unit })
    .from(items)
    .where(and(eq(items.companyId, companyId), eq(items.trackStock, true), eq(items.isActive, true)))
    .orderBy(asc(items.name));
  const ids = tracked.map((t) => t.id);
  const stock = ids.length
    ? await db
        .select()
        .from(itemStock)
        .where(and(eq(itemStock.locationId, locationId), inArray(itemStock.itemId, ids)))
    : [];
  const qty = new Map(stock.map((s) => [s.itemId, s.quantity]));
  return tracked.map((t) => ({ ...t, expected: qty.get(t.id) ?? "0.0000" }));
}
