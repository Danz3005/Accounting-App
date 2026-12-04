import type { Executor } from "@/db";
import type { Company } from "@/db/schema";
import { createAccount } from "./accounts";
import { createCompany } from "./companies";
import { createFiscalYear } from "./periods";
import { STARTER_CHART } from "./starter-chart";
import { runTx } from "./tx";

/**
 * Creates a company with the starter chart of accounts and monthly periods
 * for the given years, all in one transaction (all or nothing).
 */
export function setUpCompany(
  db: Executor,
  opts: { name: string; baseCurrency?: string; years: number[] },
): Promise<Company> {
  return runTx(db, (tx) => setUpWithin(tx, opts));
}

async function setUpWithin(
  db: Executor,
  opts: { name: string; baseCurrency?: string; years: number[] },
): Promise<Company> {
  const company = await createCompany(db, { name: opts.name, baseCurrency: opts.baseCurrency });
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
  return company;
}
