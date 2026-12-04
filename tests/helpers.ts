import { afterAll } from "vitest";
import { closeDb, getDb } from "@/db";
import { listAccounts } from "@/lib/ledger";
import { setUpCompany } from "@/lib/ledger/setup";

export const db = getDb();

afterAll(async () => {
  await closeDb();
});

let counter = 0;

/**
 * A fresh company per test (starter chart, periods for 2026) keeps tests
 * isolated without truncating tables.
 */
export async function freshCompany() {
  const company = await setUpCompany(db, {
    name: `Test Co ${process.pid}-${++counter}-${Date.now()}`,
    years: [2026],
  });
  const all = await listAccounts(db, company.id);
  const acct = (code: string) => {
    const a = all.find((x) => x.code === code);
    if (!a) throw new Error(`No account ${code}`);
    return a.id;
  };
  return {
    company,
    companyId: company.id,
    acct,
    cash: acct("1020"),
    capital: acct("3010"),
    revenue: acct("4020"),
    rent: acct("5100"),
    receivable: acct("1100"),
  };
}
