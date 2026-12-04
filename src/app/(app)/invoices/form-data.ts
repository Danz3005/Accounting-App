import "server-only";
import type { Executor } from "@/db";
import { listAccounts } from "@/lib/ledger";
import { getInvoiceSettings, listCustomers } from "@/lib/invoicing";

/** What the invoice form needs: active customers, income accounts, and whether issuing is set up. */
export async function invoiceFormData(db: Executor, companyId: number) {
  const [customers, accounts, settings] = await Promise.all([
    listCustomers(db, companyId, { activeOnly: true }),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
    getInvoiceSettings(db, companyId),
  ]);
  return {
    customers: customers.map(({ id, name }) => ({ id, name })),
    revenueAccounts: accounts.filter((a) => a.type === "income").map(({ id, code, name }) => ({ id, code, name })),
    canIssue: settings.receivableAccountId !== null,
  };
}
