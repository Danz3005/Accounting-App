import { and, eq, like } from "drizzle-orm";
import type { Executor } from "@/db";
import { accounts, companies, type Account } from "@/db/schema";
import { createAccount } from "@/lib/ledger/accounts";
import { writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";

// The opening balance account: the equity account every balance brought over
// from another system is posted against. When everything is in, its own
// balance is zero (the old system's books balanced).

export async function getOpeningAccount(db: Executor, companyId: number): Promise<Account | null> {
  const [row] = await db
    .select({ account: accounts })
    .from(companies)
    .innerJoin(accounts, eq(accounts.id, companies.openingBalanceAccountId))
    .where(eq(companies.id, companyId));
  return row?.account ?? null;
}

/** Equity accounts that can take the role: active, postable, not control, in the base currency. */
export async function openingAccountChoices(db: Executor, companyId: number): Promise<Account[]> {
  const rows = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.type, "equity"), eq(accounts.isPostable, true), eq(accounts.isActive, true)))
    .orderBy(accounts.code);
  return rows.filter((a) => !a.isControl && !a.currency);
}

export async function setOpeningBalanceAccount(db: Executor, companyId: number, accountId: number): Promise<Account> {
  return runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const [a] = await tx
      .select()
      .from(accounts)
      .where(and(eq(accounts.companyId, companyId), eq(accounts.id, accountId)));
    if (!a) throw new LedgerError("ACCOUNT_INVALID", "Choose an opening balance account.");
    const name = `${a.code} ${a.name}`;
    if (a.type !== "equity") throw new LedgerError("ACCOUNT_INVALID", `${name} is not an equity account.`);
    if (!a.isPostable || !a.isActive || a.isControl || a.currency) {
      throw new LedgerError("ACCOUNT_INVALID", `${name} must be an active, postable account in the base currency.`);
    }
    await tx.update(companies).set({ openingBalanceAccountId: a.id }).where(eq(companies.id, companyId));
    await writeAudit(tx, {
      companyId,
      entityType: "company",
      entityId: companyId,
      action: "opening_balance_account",
      details: { accountId: a.id, code: a.code },
    });
    return a;
  });
}

/** Adds an "Opening Balance Equity" account next to the other equity accounts and gives it the role. */
export async function createOpeningBalanceAccount(db: Executor, companyId: number): Promise<Account> {
  return runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const equity = await tx
      .select()
      .from(accounts)
      .where(and(eq(accounts.companyId, companyId), eq(accounts.type, "equity")))
      .orderBy(accounts.code);
    const header = equity.find((a) => !a.isPostable) ?? null;
    const taken = new Set(
      (await tx.select({ code: accounts.code }).from(accounts).where(and(eq(accounts.companyId, companyId), like(accounts.code, "39%")))).map(
        (r) => r.code,
      ),
    );
    let code = "3990";
    for (let n = 3990; n >= 3900 && taken.has(code); n--) code = String(n);
    if (taken.has(code)) code = `OPENING-${Date.now() % 100000}`;
    const created = await createAccount(tx, companyId, {
      code,
      name: "Opening Balance Equity",
      type: "equity",
      parentId: header?.id ?? null,
      description: "Balances brought over from the previous system. Zero once everything is entered.",
    });
    await tx.update(companies).set({ openingBalanceAccountId: created.id }).where(eq(companies.id, companyId));
    await writeAudit(tx, {
      companyId,
      entityType: "company",
      entityId: companyId,
      action: "opening_balance_account",
      details: { accountId: created.id, code: created.code, created: true },
    });
    return created;
  });
}
