import { and, asc, eq, like, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/db";
import { accounts, items, itemStock, locations, type Item } from "@/db/schema";
import { hasFeature } from "@/lib/features";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { writeAudit } from "@/lib/ledger/audit";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { money, toDbAmount } from "@/lib/money";
import { loadTaxCodes } from "@/lib/tax/codes";

// The product & service catalog: available to every company. Items with
// track_stock = true are stocked items, which need the inventory feature.

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

const numberText = z.union([z.string(), z.number()]).nullish();

const itemInput = z.object({
  sku: optionalText(50),
  name: z.string().trim().min(1, "Item name is required").max(200),
  description: optionalText(500),
  unit: z
    .string()
    .trim()
    .max(20)
    .nullish()
    .transform((v) => v || "each"),
  salePrice: numberText,
  taxRate: numberText,
  /** The tax code new invoice lines for this item start with; its rate replaces any typed rate. */
  taxCodeId: z.coerce.number().int().nonnegative().nullish(),
  revenueAccountId: z.coerce.number().int().nonnegative().nullish(),
  trackStock: z.boolean().optional(),
  reorderLevel: numberText,
});
export type ItemInput = z.input<typeof itemInput>;

function parse(input: ItemInput) {
  const r = itemInput.safeParse(input);
  if (!r.success) throw new LedgerError("VALIDATION", r.error.issues[0].message);
  const d = r.data;
  const blank = (v: unknown) => String(v ?? "").trim() === "";
  const salePrice = blank(d.salePrice) ? money(0) : parseQuantityLike(d.salePrice);
  if (!salePrice) throw new LedgerError("VALIDATION", "Sale price must be a number of zero or more (up to 4 decimals).");
  const taxRate = blank(d.taxRate) ? money(0) : parseQuantityLike(d.taxRate);
  if (!taxRate || taxRate.gt(100)) throw new LedgerError("VALIDATION", "Tax rate must be between 0 and 100%.");
  const reorderLevel = blank(d.reorderLevel) ? null : parseQuantityLike(d.reorderLevel);
  if (!blank(d.reorderLevel) && !reorderLevel) {
    throw new LedgerError("VALIDATION", "Reorder level must be a number of zero or more.");
  }
  return {
    sku: d.sku,
    name: d.name,
    description: d.description,
    unit: d.unit,
    salePrice: toDbAmount(salePrice),
    taxRate: toDbAmount(taxRate),
    taxCodeId: d.taxCodeId || null,
    revenueAccountId: d.revenueAccountId || null,
    trackStock: d.trackStock,
    reorderLevel: reorderLevel ? toDbAmount(reorderLevel) : null,
  };
}

/** An item with a tax code carries that code's rate. A code already on the item may be inactive. */
async function taxRateFor(db: Executor, companyId: number, data: { taxCodeId: number | null; taxRate: string }, current: number | null) {
  if (!data.taxCodeId) return data.taxRate;
  const codes = await loadTaxCodes(db, companyId, [data.taxCodeId], { requireActive: data.taxCodeId !== current });
  return codes.get(data.taxCodeId)!.rate;
}

async function assertRevenueAccount(db: Executor, companyId: number, accountId: number | null) {
  if (!accountId) return;
  const [a] = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.id, accountId)));
  if (!a) throw new LedgerError("ACCOUNT_INVALID", "Choose a valid revenue account.");
  if (a.type !== "income" || !a.isPostable || !a.isActive) {
    throw new LedgerError("ACCOUNT_INVALID", `${a.code} ${a.name} must be an active, postable income account.`);
  }
}

export async function listItems(
  db: Executor,
  companyId: number,
  opts: { activeOnly?: boolean; trackedOnly?: boolean; search?: string } = {},
): Promise<Item[]> {
  const conds: SQL[] = [eq(items.companyId, companyId)];
  if (opts.activeOnly) conds.push(eq(items.isActive, true));
  if (opts.trackedOnly) conds.push(eq(items.trackStock, true));
  const search = opts.search?.trim();
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    conds.push(or(like(items.name, pattern), like(items.sku, pattern))!);
  }
  return db
    .select()
    .from(items)
    .where(and(...conds))
    .orderBy(asc(items.name));
}

export async function getItem(db: Executor, companyId: number, id: number): Promise<Item> {
  const [row] = await db
    .select()
    .from(items)
    .where(and(eq(items.companyId, companyId), eq(items.id, id)));
  if (!row) throw new LedgerError("NOT_FOUND", `Item ${id} not found.`);
  return row;
}

export async function createItem(db: Executor, companyId: number, input: ItemInput): Promise<Item> {
  const data = parse(input);
  if (data.trackStock && !(await hasFeature(db, companyId, "inventory"))) {
    throw new LedgerError("FEATURE_DISABLED", "Turn on Inventory in Settings → Features to track stock.");
  }
  await assertRevenueAccount(db, companyId, data.revenueAccountId);
  data.taxRate = await taxRateFor(db, companyId, data, null);
  const id = await runTx(db, async (tx) => {
    const [{ id }] = await tx
      .insert(items)
      .values({ ...data, trackStock: Boolean(data.trackStock), companyId })
      .$returningId();
    await writeAudit(tx, { companyId, entityType: "item", entityId: id, action: "create", details: { name: data.name } });
    return id;
  });
  return getItem(db, companyId, id);
}

/** Stock levels are never edited here: they change only through stock documents. */
export async function updateItem(
  db: Executor,
  companyId: number,
  id: number,
  input: ItemInput & { isActive?: boolean },
): Promise<Item> {
  const current = await getItem(db, companyId, id);
  const data = parse(input);
  const trackStock = data.trackStock ?? current.trackStock;
  if (trackStock && !current.trackStock && !(await hasFeature(db, companyId, "inventory"))) {
    throw new LedgerError("FEATURE_DISABLED", "Turn on Inventory in Settings → Features to track stock.");
  }
  if (!trackStock && current.trackStock && !money(current.quantityOnHand).isZero()) {
    throw new LedgerError("VALIDATION", "This item still has stock. Adjust it to zero before it stops tracking stock.");
  }
  if (input.isActive === false && !money(current.quantityOnHand).isZero()) {
    throw new LedgerError("VALIDATION", "This item still has stock. Adjust it to zero before deactivating it.");
  }
  await assertRevenueAccount(db, companyId, data.revenueAccountId);
  data.taxRate = await taxRateFor(db, companyId, data, current.taxCodeId);
  await runTx(db, async (tx) => {
    await tx
      .update(items)
      .set({ ...data, trackStock, ...(input.isActive === undefined ? {} : { isActive: input.isActive }) })
      .where(and(eq(items.companyId, companyId), eq(items.id, id)));
    await writeAudit(tx, { companyId, entityType: "item", entityId: id, action: "update", details: { name: data.name } });
  });
  return getItem(db, companyId, id);
}

/** Quantity of one item at every location that has (or had) it. */
export async function itemStockByLocation(db: Executor, companyId: number, itemId: number) {
  return db
    .select({ locationId: locations.id, code: locations.code, name: locations.name, quantity: itemStock.quantity })
    .from(itemStock)
    .innerJoin(locations, eq(locations.id, itemStock.locationId))
    .where(and(eq(itemStock.itemId, itemId), eq(locations.companyId, companyId)))
    .orderBy(asc(locations.code));
}
