import { and, eq, sql } from "drizzle-orm";
import type { Executor, Tx } from "@/db";
import { accounts, bills, companies, supplierCredits, supplierPayments } from "@/db/schema";
import { writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { billPaidSql, supplierCreditUnusedSql, supplierPaymentUnusedSql } from "./settled";

// Which accounts bills and supplier payments post to.

export interface PurchaseSettings {
  /** Credited by every bill (and receipt on account); debited by supplier payments. */
  payableAccountId: number | null;
  /** Where supplier payments come from unless another account is chosen. */
  defaultPaymentAccountId: number | null;
  /** Tax on bills is reclaimed: debited to the sales tax account (Invoice settings). */
  salesTaxAccountId: number | null;
  nextBillNumber: number;
}

export async function getPurchaseSettings(db: Executor, companyId: number): Promise<PurchaseSettings> {
  const [row] = await db
    .select({
      payableAccountId: companies.payableAccountId,
      defaultPaymentAccountId: companies.defaultPaymentAccountId,
      salesTaxAccountId: companies.salesTaxAccountId,
      nextBillNumber: companies.nextBillNumber,
    })
    .from(companies)
    .where(eq(companies.id, companyId));
  if (!row) throw new LedgerError("NOT_FOUND", `Company ${companyId} not found.`);
  return row;
}

/**
 * The Accounts Payable account holds what unpaid bills owe and the supplier
 * credit not yet used, so it can only change while there is neither.
 */
export async function assertPayableChangeAllowed(
  tx: Executor,
  companyId: number,
  currentId: number | null,
  nextId: number | null,
): Promise<void> {
  if (currentId === nextId || currentId === null) return;
  const [open] = await tx
    .select({ id: bills.id })
    .from(bills)
    .where(and(eq(bills.companyId, companyId), eq(bills.status, "posted"), sql`${bills.total} > ${billPaidSql}`))
    .limit(1);
  if (open) {
    throw new LedgerError(
      "VALIDATION",
      "The Accounts Payable account can't change while bills are unpaid: what they owe is held there.",
    );
  }
  const [payment] = await tx
    .select({ id: supplierPayments.id })
    .from(supplierPayments)
    .where(
      and(eq(supplierPayments.companyId, companyId), eq(supplierPayments.status, "posted"), sql`${supplierPaymentUnusedSql} > 0`),
    )
    .limit(1);
  const [note] = await tx
    .select({ id: supplierCredits.id })
    .from(supplierCredits)
    .where(
      and(eq(supplierCredits.companyId, companyId), eq(supplierCredits.status, "posted"), sql`${supplierCreditUnusedSql} > 0`),
    )
    .limit(1);
  if (payment || note) {
    throw new LedgerError(
      "VALIDATION",
      "The Accounts Payable account can't change while supplier credit is unused: it is held there. Apply it to bills or record its refund first.",
    );
  }
}

async function assertPostable(tx: Tx, companyId: number, id: number, type: "asset" | "liability", what: string) {
  const [a] = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.id, id)));
  if (!a) throw new LedgerError("ACCOUNT_INVALID", `Choose a valid ${what} account.`);
  if (a.type !== type) {
    throw new LedgerError("ACCOUNT_INVALID", `The ${what} account must be a${type === "asset" ? "n" : ""} ${type} account.`);
  }
  if (!a.isPostable || !a.isActive || a.isControl) {
    throw new LedgerError("ACCOUNT_INVALID", `${a.code} ${a.name} must be an active, postable account that isn't a control account.`);
  }
}

export async function updatePurchaseSettings(
  db: Executor,
  companyId: number,
  input: { payableAccountId: number | null; defaultPaymentAccountId: number | null },
): Promise<PurchaseSettings> {
  await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    if (!input.payableAccountId) throw new LedgerError("VALIDATION", "Choose an Accounts Payable account.");
    await assertPostable(tx, companyId, input.payableAccountId, "liability", "accounts payable");
    if (input.payableAccountId === company.salesTaxAccountId) {
      throw new LedgerError("VALIDATION", "Accounts Payable and sales tax must be separate accounts.");
    }
    if (input.defaultPaymentAccountId) {
      await assertPostable(tx, companyId, input.defaultPaymentAccountId, "asset", "pay from");
      if (input.defaultPaymentAccountId === company.receivableAccountId) {
        throw new LedgerError("VALIDATION", "Suppliers can't be paid from Accounts Receivable. Choose a cash or bank account.");
      }
    }
    await assertPayableChangeAllowed(tx, companyId, company.payableAccountId, input.payableAccountId);
    await tx
      .update(companies)
      .set({ payableAccountId: input.payableAccountId, defaultPaymentAccountId: input.defaultPaymentAccountId || null })
      .where(eq(companies.id, companyId));
    await writeAudit(tx, {
      companyId,
      entityType: "company",
      entityId: companyId,
      action: "purchase_settings",
      details: { ...input },
    });
  });
  return getPurchaseSettings(db, companyId);
}
