import "server-only";
import type { Executor } from "@/db";
import { getInvoiceSettings } from "@/lib/invoicing/settings";
import { listAccounts } from "@/lib/ledger";
import { getPurchaseSettings, listSuppliers } from "@/lib/purchasing";

/**
 * What the bill form needs: active suppliers with their terms, the accounts a
 * line can be debited to (no control, payable, receivable or tax accounts,
 * no income or equity) and whether posting is set up.
 */
export async function billFormData(db: Executor, companyId: number) {
  const [suppliers, accounts, settings, invoiceSettings] = await Promise.all([
    listSuppliers(db, companyId, { activeOnly: true }),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
    getPurchaseSettings(db, companyId),
    getInvoiceSettings(db, companyId),
  ]);
  const excluded = new Set(
    [settings.payableAccountId, settings.salesTaxAccountId, invoiceSettings.receivableAccountId].filter(
      (v): v is number => v !== null,
    ),
  );
  return {
    suppliers: suppliers.map(({ id, name, paymentTermsDays }) => ({ id, name, paymentTermsDays })),
    accounts: accounts
      .filter((a) => ["expense", "asset", "liability"].includes(a.type) && !a.isControl && !excluded.has(a.id))
      .map(({ id, code, name, type }) => ({ id, code, name, type })),
    canPost: settings.payableAccountId !== null,
  };
}
