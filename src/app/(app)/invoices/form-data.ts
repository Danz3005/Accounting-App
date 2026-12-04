import "server-only";
import type { Executor } from "@/db";
import { listItems } from "@/lib/catalog/items";
import { listAccounts } from "@/lib/ledger";
import { getInvoiceSettings, listCustomers } from "@/lib/invoicing";
import type { CatalogItemOption } from "@/components/invoice-form";
import { activeLocationOptions, stockItemOptions } from "../inventory/form-data";

/**
 * What the invoice form needs: active customers, income accounts, catalog
 * items, whether issuing is set up and, with inventory on, the locations
 * and stock levels.
 */
export async function invoiceFormData(db: Executor, companyId: number, inventory: boolean) {
  const [customers, accounts, settings, catalog, stocked, locations] = await Promise.all([
    listCustomers(db, companyId, { activeOnly: true }),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
    getInvoiceSettings(db, companyId),
    listItems(db, companyId, { activeOnly: true }),
    inventory ? stockItemOptions(db, companyId) : Promise.resolve([]),
    inventory ? activeLocationOptions(db, companyId) : Promise.resolve([]),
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
    revenueAccountId: i.revenueAccountId,
    // Stock only matters (and is only checked) with inventory on.
    stock: inventory && i.trackStock ? (stockById.get(i.id) ?? {}) : null,
  }));
  return {
    customers: customers.map(({ id, name }) => ({ id, name })),
    revenueAccounts: accounts.filter((a) => a.type === "income").map(({ id, code, name }) => ({ id, code, name })),
    canIssue: settings.receivableAccountId !== null,
    items,
    locations,
  };
}
