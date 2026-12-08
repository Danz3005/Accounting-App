import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import type { Executor } from "@/db";
import { fxFormData } from "@/lib/currency/form-data";
import { itemStock, items } from "@/db/schema";
import { listItems } from "@/lib/catalog/items";
import { averageCost, getInventorySettings, listLocations, listSuppliers } from "@/lib/inventory";
import { listAccounts } from "@/lib/ledger";
import { toDbAmount } from "@/lib/money";
import type { StockItemOption } from "@/components/stock-lines";

/**
 * Active stocked items with their average cost and quantity per location.
 * `include` keeps the named items in the list even when inactive (a draft
 * that already names them).
 */
export async function stockItemOptions(db: Executor, companyId: number, include: number[] = []): Promise<StockItemOption[]> {
  const all = await listItems(db, companyId, { trackedOnly: true });
  const tracked = all.filter((i) => i.isActive || include.includes(i.id));
  const ids = tracked.map((i) => i.id);
  const stock = ids.length
    ? await db
        .select({ itemId: itemStock.itemId, locationId: itemStock.locationId, quantity: itemStock.quantity })
        .from(itemStock)
        .innerJoin(items, eq(items.id, itemStock.itemId))
        .where(and(eq(items.companyId, companyId), inArray(itemStock.itemId, ids)))
    : [];
  return tracked.map((i) => {
    const avg = averageCost(i.quantityOnHand, i.inventoryValue);
    return {
      id: i.id,
      name: i.name,
      sku: i.sku,
      unit: i.unit,
      averageCost: avg ? toDbAmount(avg) : null,
      stock: Object.fromEntries(stock.filter((s) => s.itemId === i.id).map((s) => [s.locationId, s.quantity])),
    };
  });
}

export async function activeLocationOptions(db: Executor, companyId: number) {
  const locs = await listLocations(db, companyId, { activeOnly: true });
  return locs.map(({ id, code, name }) => ({ id, code, name }));
}

/** Postable, active accounts that are not control accounts (stock documents may not offset against them). */
export async function offsetAccountOptions(db: Executor, companyId: number) {
  const accounts = await listAccounts(db, companyId, { activeOnly: true, postableOnly: true });
  // Foreign-currency bank accounts move through payments and journal entries, which carry the foreign amount.
  return accounts.filter((a) => !a.isControl && !a.currency).map(({ id, code, name, type }) => ({ id, code, name, type }));
}

export async function receiptFormData(ctx: {
  db: Executor;
  companyId: number;
  company: { baseCurrency: string };
  foreignCurrencies: string[];
}) {
  const { db, companyId } = ctx;
  const [suppliers, locations, items, accounts, settings, fx] = await Promise.all([
    listSuppliers(db, companyId, { activeOnly: true }),
    activeLocationOptions(db, companyId),
    stockItemOptions(db, companyId),
    offsetAccountOptions(db, companyId),
    getInventorySettings(db, companyId),
    fxFormData(db, ctx),
  ]);
  return {
    suppliers: suppliers.map(({ id, name, currency }) => ({ id, name, currency })),
    locations,
    items,
    // Paid on credit (payables) or now (cash and bank accounts).
    creditAccounts: accounts.filter((a) => a.type === "liability" || a.type === "asset"),
    defaultCreditAccountId: settings.payableAccountId,
    payableAccountId: settings.payableAccountId,
    fx,
  };
}
