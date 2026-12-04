/**
 * Seeds the TEST database (accounting_test) with a demo user and company for
 * clicking through the app on the web-e2e dev server (port 3001).
 * Always targets DB_NAME_TEST, never the real books. `npm test` wipes this data.
 *
 *   npm run db:seed-e2e
 */
import { closeDb, getDb } from "../src/db";
import { getUserByEmail, registerUser } from "../src/lib/auth/users";
import { setUpCompany } from "../src/lib/ledger/setup";

export const E2E_USER = {
  name: "E2E Tester",
  email: "e2e@example.test",
  password: "e2e-test-password-1",
};

async function main() {
  if (!process.env.DB_NAME_TEST) throw new Error("DB_NAME_TEST is not set.");
  process.env.DB_NAME = process.env.DB_NAME_TEST;
  const db = getDb();
  if (await getUserByEmail(db, E2E_USER.email)) {
    console.log(`${E2E_USER.email} already exists in ${process.env.DB_NAME}; nothing to seed.`);
    return;
  }
  const user = await registerUser(db, E2E_USER);
  const year = new Date().getFullYear();
  await setUpCompany(db, { name: "E2E Company", years: [year, year + 1], ownerUserId: user.id });
  console.log(`Seeded ${E2E_USER.email} and "E2E Company" in ${process.env.DB_NAME}.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(closeDb);
