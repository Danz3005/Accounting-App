import { closeDb, getDb } from "../src/db";
import { getDefaultCompany } from "../src/lib/ledger/companies";
import { setUpCompany } from "../src/lib/ledger/setup";

async function main() {
  const db = getDb();
  const existing = await getDefaultCompany(db);
  if (existing) {
    console.log(`Company "${existing.name}" already exists; nothing to seed.`);
    return;
  }
  const year = new Date().getFullYear();
  const company = await setUpCompany(db, { name: "My Company", baseCurrency: "USD", years: [year, year + 1] });
  console.log(`Created "${company.name}" with the starter chart of accounts and periods for ${year}-${year + 1}.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(closeDb);
