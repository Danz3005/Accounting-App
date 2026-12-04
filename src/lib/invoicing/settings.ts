import { and, eq } from "drizzle-orm";
import type { Executor } from "@/db";
import { accounts, companies, type AccountType } from "@/db/schema";
import { writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";

export interface InvoiceSettings {
  receivableAccountId: number | null;
  salesTaxAccountId: number | null;
  /** Where customer payments are deposited unless another account is chosen. */
  defaultDepositAccountId: number | null;
  nextInvoiceNumber: number;
}

export async function getInvoiceSettings(db: Executor, companyId: number): Promise<InvoiceSettings> {
  const [row] = await db
    .select({
      receivableAccountId: companies.receivableAccountId,
      salesTaxAccountId: companies.salesTaxAccountId,
      defaultDepositAccountId: companies.defaultDepositAccountId,
      nextInvoiceNumber: companies.nextInvoiceNumber,
    })
    .from(companies)
    .where(eq(companies.id, companyId));
  if (!row) throw new LedgerError("NOT_FOUND", `Company ${companyId} not found.`);
  return row;
}

async function assertAccount(db: Executor, companyId: number, id: number, type: AccountType, what: string) {
  const [a] = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.id, id)));
  if (!a) throw new LedgerError("ACCOUNT_INVALID", `Choose a valid ${what} account.`);
  if (a.type !== type) throw new LedgerError("ACCOUNT_INVALID", `The ${what} account must be a${type === "asset" ? "n" : ""} ${type} account.`);
  if (!a.isPostable || !a.isActive) {
    throw new LedgerError("ACCOUNT_INVALID", `${a.code} ${a.name} must be an active, postable account.`);
  }
}

/** Which accounts issuing an invoice posts to: receivable (asset) and sales tax (liability). */
export async function updateInvoiceSettings(
  db: Executor,
  companyId: number,
  input: { receivableAccountId: number | null; salesTaxAccountId: number | null; defaultDepositAccountId?: number | null },
): Promise<InvoiceSettings> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    if (!input.receivableAccountId) throw new LedgerError("VALIDATION", "Choose an Accounts Receivable account.");
    await assertAccount(tx, companyId, input.receivableAccountId, "asset", "receivable");
    if (input.salesTaxAccountId) {
      await assertAccount(tx, companyId, input.salesTaxAccountId, "liability", "sales tax");
    }
    if (input.defaultDepositAccountId) {
      await assertAccount(tx, companyId, input.defaultDepositAccountId, "asset", "deposit");
      if (input.defaultDepositAccountId === input.receivableAccountId) {
        throw new LedgerError("VALIDATION", "Payments can't be deposited to the Accounts Receivable account.");
      }
    }
    await tx
      .update(companies)
      .set({
        receivableAccountId: input.receivableAccountId,
        salesTaxAccountId: input.salesTaxAccountId || null,
        ...(input.defaultDepositAccountId === undefined
          ? {}
          : { defaultDepositAccountId: input.defaultDepositAccountId || null }),
      })
      .where(eq(companies.id, companyId));
    await writeAudit(tx, {
      companyId,
      entityType: "company",
      entityId: companyId,
      action: "invoice_settings",
      details: { ...input },
    });
  });
  return getInvoiceSettings(db, companyId);
}
