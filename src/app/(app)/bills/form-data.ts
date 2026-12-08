import "server-only";
import type { Executor } from "@/db";
import { fxFormData } from "@/lib/currency/form-data";
import { getInvoiceSettings } from "@/lib/invoicing/settings";
import { listAccounts } from "@/lib/ledger";
import { getPurchaseSettings, listSuppliers } from "@/lib/purchasing";
import { taxCodeOptions } from "../settings/tax-codes/options";

/**
 * What the bill form needs: active suppliers with their terms, the accounts a
 * line can be debited to (no control, payable, receivable or tax accounts,
 * no income or equity), the tax codes, whether posting is set up and, for companies with
 * foreign currencies, the rate table.
 */
export async function billFormData(ctx: {
  db: Executor;
  companyId: number;
  company: { baseCurrency: string };
  foreignCurrencies: string[];
}) {
  const { db, companyId } = ctx;
  const [suppliers, accounts, settings, invoiceSettings, fx, taxCodes] = await Promise.all([
    listSuppliers(db, companyId, { activeOnly: true }),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
    getPurchaseSettings(db, companyId),
    getInvoiceSettings(db, companyId),
    fxFormData(db, ctx),
    taxCodeOptions(db, companyId),
  ]);
  const excluded = new Set(
    [settings.payableAccountId, settings.salesTaxAccountId, invoiceSettings.receivableAccountId].filter(
      (v): v is number => v !== null,
    ),
  );
  return {
    suppliers: suppliers.map(({ id, name, paymentTermsDays, currency }) => ({ id, name, paymentTermsDays, currency })),
    accounts: accounts
      .filter((a) => ["expense", "asset", "liability"].includes(a.type) && !a.isControl && !excluded.has(a.id))
      .map(({ id, code, name, type }) => ({ id, code, name, type })),
    taxCodes,
    canPost: settings.payableAccountId !== null,
    fx,
  };
}
