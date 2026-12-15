import type { Executor } from "@/db";
import { and, eq, inArray } from "drizzle-orm";
import { accounts, companies, type Company } from "@/db/schema";
import { createAccount } from "./accounts";
import { createCompany } from "./companies";
import { createFiscalYear } from "./periods";
import { STARTER_CHART } from "./starter-chart";
import { runTx } from "./tx";
import { addOwner } from "@/lib/auth/members";
import { enableInventory } from "@/lib/inventory/module";

export interface SetupOptions {
  name: string;
  baseCurrency?: string;
  years: number[];
  ownerUserId?: number;
  /** Turn on the optional inventory module straight away. */
  inventory?: boolean;
}

/**
 * Creates a company with the starter chart of accounts and monthly periods
 * for the given years, all in one transaction (all or nothing).
 */
export function setUpCompany(
  db: Executor,
  opts: SetupOptions,
): Promise<Company> {
  return runTx(db, (tx) => setUpWithin(tx, opts));
}

async function setUpWithin(db: Executor, opts: SetupOptions): Promise<Company> {
  const company = await createCompany(db, { name: opts.name, baseCurrency: opts.baseCurrency });
  if (opts.ownerUserId) await addOwner(db, company.id, opts.ownerUserId);
  const idsByCode = new Map<string, number>();
  for (const a of STARTER_CHART) {
    const created = await createAccount(db, company.id, {
      code: a.code,
      name: a.name,
      type: a.type,
      isPostable: !a.header,
      parentId: a.parent ? idsByCode.get(a.parent) : null,
    });
    idsByCode.set(a.code, created.id);
  }
  for (const year of opts.years) await createFiscalYear(db, company.id, year);
  const settings = {
    receivableAccountId: idsByCode.get("1100") ?? null,
    salesTaxAccountId: idsByCode.get("2100") ?? null,
    inventoryAccountId: idsByCode.get("1200") ?? null,
    cogsAccountId: idsByCode.get("5010") ?? null,
    adjustmentAccountId: idsByCode.get("5020") ?? null,
    payableAccountId: idsByCode.get("2010") ?? null,
    defaultDepositAccountId: idsByCode.get("1020") ?? null,
    defaultPaymentAccountId: idsByCode.get("1020") ?? null,
    openingBalanceAccountId: idsByCode.get("3990") ?? null,
  };
  await db.update(companies).set(settings).where(eq(companies.id, company.id));
  // The starter chart's cash and bank accounts count as cash in the cash flow statement.
  const cashIds = ["1010", "1020"].map((code) => idsByCode.get(code)).filter((id): id is number => id !== undefined);
  if (cashIds.length) {
    await db
      .update(accounts)
      .set({ isCash: true })
      .where(and(eq(accounts.companyId, company.id), inArray(accounts.id, cashIds)));
  }
  if (opts.inventory) await enableInventory(db, company.id, settings);
  return { ...company, ...settings };
}
