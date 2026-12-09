import "server-only";
import type { Executor } from "@/db";
import { fxFormData } from "@/lib/currency/form-data";
import { CATALOG_ENABLED } from "@/lib/catalog/enabled";
import { listItems } from "@/lib/catalog/items";
import { listAccounts } from "@/lib/ledger";
import { getInvoiceSettings, listCustomers } from "@/lib/invoicing";
import type { CatalogItemOption } from "@/components/invoice-form";
import { activeLocationOptions, stockItemOptions } from "../inventory/form-data";
import { taxCodeOptions } from "../settings/tax-codes/options";

/**
 * What the invoice form needs: active customers, income accounts, catalog
 * items, tax codes, whether issuing is set up, with inventory on the locations and
 * stock levels, and for companies with foreign currencies the rate table.
 */
export async function invoiceFormData(ctx: {
  db: Executor;
  companyId: number;
  inventory: boolean;
  company: { baseCurrency: string };
  foreignCurrencies: string[];
}) {
  const { db, companyId, inventory } = ctx;
  const [customers, accounts, settings, catalog, stocked, locations, fx, taxCodes] = await Promise.all([
    listCustomers(db, companyId, { activeOnly: true }),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
    getInvoiceSettings(db, companyId),
    // No item picker while the product & service catalog is switched off (src/lib/catalog/enabled.ts).
    CATALOG_ENABLED ? listItems(db, companyId, { activeOnly: true }) : Promise.resolve([]),
    inventory ? stockItemOptions(db, companyId) : Promise.resolve([]),
    inventory ? activeLocationOptions(db, companyId) : Promise.resolve([]),
    fxFormData(db, ctx),
    taxCodeOptions(db, companyId),
  ]);
  const stockById = new Map(stocked.map((s) => [s.id, s.stock]));
  const items: CatalogItemOption[] = catalog.map((i) => ({
    id: i.id,
    name: i.name,
    sku: i.sku,
    description: i.description,
    unit: i.unit,
    salePrice: i.salePrice,
    taxRate: i.taxRate,
    taxCodeId: i.taxCodeId,
    revenueAccountId: i.revenueAccountId,
    // Stock only matters (and is only checked) with inventory on.
    stock: inventory && i.trackStock ? (stockById.get(i.id) ?? {}) : null,
  }));
  return {
    customers: customers.map(({ id, name, currency }) => ({ id, name, currency })),
    revenueAccounts: accounts.filter((a) => a.type === "income").map(({ id, code, name }) => ({ id, code, name })),
    canIssue: settings.receivableAccountId !== null,
    items,
    taxCodes,
    locations,
    fx,
  };
}
