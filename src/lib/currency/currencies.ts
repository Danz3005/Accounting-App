import { and, asc, eq, sql } from "drizzle-orm";
import type { Executor, Tx } from "@/db";
import { accounts, companies, companyCurrencies, customers, exchangeRates, journalLines, suppliers } from "@/db/schema";
import { writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { isCurrencyCode } from "./codes";

// Which currencies a company uses, and where exchange differences post.
//
// The ledger is always in the base currency. A foreign currency is "on" for
// a company once it is listed here; customers, suppliers and cash accounts
// can then be set to it. Everywhere else a NULL currency means the base
// currency.

export interface CurrencyContext {
  base: string;
  /** Foreign currencies in use, sorted. Empty for a single-currency company. */
  foreign: string[];
  fxGainLossAccountId: number | null;
  fxUnrealisedAccountId: number | null;
}

export async function currencyContext(db: Executor, companyId: number): Promise<CurrencyContext> {
  const [company] = await db
    .select({
      base: companies.baseCurrency,
      fxGainLossAccountId: companies.fxGainLossAccountId,
      fxUnrealisedAccountId: companies.fxUnrealisedAccountId,
    })
    .from(companies)
    .where(eq(companies.id, companyId));
  if (!company) throw new LedgerError("NOT_FOUND", `Company ${companyId} not found.`);
  const rows = await db
    .select({ currency: companyCurrencies.currency })
    .from(companyCurrencies)
    .where(eq(companyCurrencies.companyId, companyId))
    .orderBy(asc(companyCurrencies.currency));
  return { ...company, foreign: rows.map((r) => r.currency) };
}

/** The company's foreign currencies, sorted. Empty for a single-currency company. */
export async function listForeignCurrencies(db: Executor, companyId: number): Promise<string[]> {
  const rows = await db
    .select({ currency: companyCurrencies.currency })
    .from(companyCurrencies)
    .where(eq(companyCurrencies.companyId, companyId))
    .orderBy(asc(companyCurrencies.currency));
  return rows.map((r) => r.currency);
}

/**
 * Reads a currency chosen on a form: blank or the base currency is stored as
 * NULL; a foreign one must be switched on for the company.
 */
export async function resolveCurrency(
  db: Executor,
  companyId: number,
  input: string | null | undefined,
): Promise<string | null> {
  const code = (input ?? "").trim().toUpperCase();
  if (!code) return null;
  const ctx = await currencyContext(db, companyId);
  if (code === ctx.base) return null;
  if (!ctx.foreign.includes(code)) {
    throw new LedgerError("VALIDATION", `${code} is not one of this company's currencies. Add it under Settings → Currencies first.`);
  }
  return code;
}

/** The two exchange accounts: active, postable income or expense accounts, not control accounts. */
async function assertFxAccount(tx: Executor, companyId: number, accountId: number, what: string) {
  const [a] = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.id, accountId)));
  if (!a) throw new LedgerError("ACCOUNT_INVALID", `Choose the ${what} account.`);
  if (!a.isPostable || !a.isActive || a.isControl || (a.type !== "income" && a.type !== "expense")) {
    throw new LedgerError("ACCOUNT_INVALID", `The ${what} account must be an active income or expense account.`);
  }
}

async function freeCode(tx: Tx, companyId: number, start: number): Promise<string> {
  const rows = await tx.select({ code: accounts.code }).from(accounts).where(eq(accounts.companyId, companyId));
  const used = new Set(rows.map((r) => r.code));
  let n = start;
  while (used.has(String(n))) n++;
  return String(n);
}

/** Creates the default exchange accounts (4910, 4920 when free) for a company that has none set. */
async function ensureFxAccounts(tx: Tx, companyId: number, company: { fxGainLossAccountId: number | null; fxUnrealisedAccountId: number | null }) {
  if (company.fxGainLossAccountId && company.fxUnrealisedAccountId) return;
  const [header] = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.type, "income"), eq(accounts.isPostable, false)))
    .orderBy(asc(accounts.code))
    .limit(1);
  const create = async (start: number, name: string, description: string) => {
    const code = await freeCode(tx, companyId, start);
    const [{ id }] = await tx
      .insert(accounts)
      .values({ companyId, code, name, type: "income", parentId: header?.id ?? null, description })
      .$returningId();
    await writeAudit(tx, { companyId, entityType: "account", entityId: id, action: "create", details: { code, name, type: "income" } });
    return id;
  };
  const gainLoss =
    company.fxGainLossAccountId ??
    (await create(4910, "Exchange Gains and Losses", "Realised when a foreign invoice or bill is settled at a different rate."));
  const unrealised =
    company.fxUnrealisedAccountId ??
    (await create(4920, "Unrealised Exchange Gains and Losses", "Posted by revaluation of open foreign balances."));
  await tx
    .update(companies)
    .set({ fxGainLossAccountId: gainLoss, fxUnrealisedAccountId: unrealised })
    .where(eq(companies.id, companyId));
}

/** Switches a foreign currency on. The first one also creates the exchange accounts if none are set. */
export async function addCurrency(db: Executor, companyId: number, code: string): Promise<void> {
  const currency = code.trim().toUpperCase();
  if (!isCurrencyCode(currency)) throw new LedgerError("VALIDATION", "Choose a currency from the list.");
  await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    if (currency === company.baseCurrency) {
      throw new LedgerError("VALIDATION", `${currency} is this company's base currency already.`);
    }
    const [existing] = await tx
      .select({ currency: companyCurrencies.currency })
      .from(companyCurrencies)
      .where(and(eq(companyCurrencies.companyId, companyId), eq(companyCurrencies.currency, currency)));
    if (existing) return;
    await ensureFxAccounts(tx, companyId, company);
    await tx.insert(companyCurrencies).values({ companyId, currency });
    await writeAudit(tx, { companyId, entityType: "company", entityId: companyId, action: "add_currency", details: { currency } });
  });
}

/**
 * Keeps a cash account in a foreign currency (or back in the base currency):
 * every line on it then carries the amount in that currency, and it is
 * revalued. Only a postable, non-control asset account that is not Accounts
 * Receivable and has no entries yet; it becomes a cash account.
 */
export async function setAccountCurrency(
  db: Executor,
  companyId: number,
  accountId: number,
  code: string | null,
): Promise<void> {
  await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    const [account] = await tx
      .select()
      .from(accounts)
      .where(and(eq(accounts.companyId, companyId), eq(accounts.id, accountId)));
    if (!account) throw new LedgerError("ACCOUNT_INVALID", "Choose the ledger account.");
    if (account.type !== "asset" || !account.isPostable || account.isControl || account.id === company.receivableAccountId) {
      throw new LedgerError(
        "ACCOUNT_INVALID",
        `${account.code} ${account.name} can't be kept in a foreign currency. Choose a cash or bank asset account.`,
      );
    }
    const currency = await resolveCurrency(tx, companyId, code);
    if (currency === account.currency) {
      if (!account.isCash) await tx.update(accounts).set({ isCash: true }).where(eq(accounts.id, account.id));
      return;
    }
    // Every line of a foreign account carries its foreign amount, so the account must start empty.
    const [used] = await tx.select({ id: journalLines.id }).from(journalLines).where(eq(journalLines.accountId, account.id)).limit(1);
    if (used) {
      throw new LedgerError(
        "VALIDATION",
        `${account.code} ${account.name} already has entries in ${company.baseCurrency}. Create a new ledger account for ${currency ?? company.baseCurrency}.`,
      );
    }
    await tx.update(accounts).set({ currency, isCash: true }).where(eq(accounts.id, account.id));
    await writeAudit(tx, {
      companyId,
      entityType: "account",
      entityId: account.id,
      action: "update",
      details: { before: { currency: account.currency }, after: { currency, isCash: true } },
    });
  });
}

/** Switches a currency off again. Only while nothing uses it; its rates go with it. */
export async function removeCurrency(db: Executor, companyId: number, code: string): Promise<void> {
  const currency = code.trim().toUpperCase();
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const [used] = await tx
      .select({
        n: sql<number>`(SELECT COUNT(*) FROM customers c WHERE c.company_id = ${companyId} AND c.currency = ${currency})
          + (SELECT COUNT(*) FROM suppliers s WHERE s.company_id = ${companyId} AND s.currency = ${currency})
          + (SELECT COUNT(*) FROM accounts a WHERE a.company_id = ${companyId} AND a.currency = ${currency})`,
      })
      .from(companies)
      .where(eq(companies.id, companyId));
    if (Number(used?.n ?? 0) > 0) {
      throw new LedgerError(
        "VALIDATION",
        `${currency} is used by a customer, supplier or bank account and can't be removed.`,
      );
    }
    await tx.delete(exchangeRates).where(and(eq(exchangeRates.companyId, companyId), eq(exchangeRates.currency, currency)));
    await tx
      .delete(companyCurrencies)
      .where(and(eq(companyCurrencies.companyId, companyId), eq(companyCurrencies.currency, currency)));
    await writeAudit(tx, { companyId, entityType: "company", entityId: companyId, action: "remove_currency", details: { currency } });
  });
}

/** Sets the accounts that realised and unrealised exchange differences post to. */
export async function updateFxAccounts(
  db: Executor,
  companyId: number,
  input: { fxGainLossAccountId: number; fxUnrealisedAccountId: number },
): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    await assertFxAccount(tx, companyId, input.fxGainLossAccountId, "realised exchange gain/loss");
    await assertFxAccount(tx, companyId, input.fxUnrealisedAccountId, "unrealised exchange gain/loss");
    await tx
      .update(companies)
      .set({ fxGainLossAccountId: input.fxGainLossAccountId, fxUnrealisedAccountId: input.fxUnrealisedAccountId })
      .where(eq(companies.id, companyId));
    await writeAudit(tx, { companyId, entityType: "company", entityId: companyId, action: "update_fx_accounts", details: input });
  });
}

/** How many customers, suppliers and bank accounts use each foreign currency (for the settings page). */
export async function currencyUsage(db: Executor, companyId: number) {
  const [c, s, a] = await Promise.all([
    db
      .select({ currency: customers.currency, n: sql<number>`COUNT(*)` })
      .from(customers)
      .where(eq(customers.companyId, companyId))
      .groupBy(customers.currency),
    db
      .select({ currency: suppliers.currency, n: sql<number>`COUNT(*)` })
      .from(suppliers)
      .where(eq(suppliers.companyId, companyId))
      .groupBy(suppliers.currency),
    db
      .select({ currency: accounts.currency, n: sql<number>`COUNT(*)` })
      .from(accounts)
      .where(eq(accounts.companyId, companyId))
      .groupBy(accounts.currency),
  ]);
  const usage = new Map<string, { customers: number; suppliers: number; cashAccounts: number }>();
  const slot = (code: string) => {
    if (!usage.has(code)) usage.set(code, { customers: 0, suppliers: 0, cashAccounts: 0 });
    return usage.get(code)!;
  };
  for (const r of c) if (r.currency) slot(r.currency).customers = Number(r.n);
  for (const r of s) if (r.currency) slot(r.currency).suppliers = Number(r.n);
  for (const r of a) if (r.currency) slot(r.currency).cashAccounts = Number(r.n);
  return usage;
}
