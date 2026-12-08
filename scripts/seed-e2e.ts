/**
 * Seeds the TEST database (accounting_test) with a demo user (the owner), a
 * second user with view-only access and their company, for clicking through
 * the app on the web-e2e dev server (port 3001).
 * Always targets DB_NAME_TEST, never the real books. `npm test` wipes this data.
 *
 *   npm run db:seed-e2e
 */
import { closeDb, getDb } from "../src/db";
import { addMember, getMembership } from "../src/lib/auth/members";
import { getUserByEmail, registerUser } from "../src/lib/auth/users";
import { setUpCompany } from "../src/lib/ledger/setup";

export const E2E_USER = {
  name: "E2E Tester",
  email: "e2e@example.test",
  password: "e2e-test-password-1",
};

/** Signs in to the same company with the Viewer role, to check the read-only screens. */
export const E2E_VIEWER = {
  name: "E2E Viewer",
  email: "e2e-viewer@example.test",
  password: "e2e-viewer-password-1",
};

async function main() {
  if (!process.env.DB_NAME_TEST) throw new Error("DB_NAME_TEST is not set.");
  process.env.DB_NAME = process.env.DB_NAME_TEST;
  const db = getDb();
  let owner = await getUserByEmail(db, E2E_USER.email);
  if (owner) {
    console.log(`${E2E_USER.email} already exists in ${process.env.DB_NAME}.`);
  } else {
    owner = await registerUser(db, E2E_USER);
    const year = new Date().getFullYear();
    await setUpCompany(db, { name: "E2E Company", years: [year, year + 1], ownerUserId: owner.id });
    console.log(`Seeded ${E2E_USER.email} and "E2E Company" in ${process.env.DB_NAME}.`);
  }

  // The viewer is added on its own, so a database seeded before it existed gets it too.
  if (await getUserByEmail(db, E2E_VIEWER.email)) {
    console.log(`${E2E_VIEWER.email} already exists in ${process.env.DB_NAME}.`);
    return;
  }
  const membership = await getMembership(db, owner.id);
  if (!membership) throw new Error(`${E2E_USER.email} has no company; run "npm test" to empty the test database, then seed again.`);
  await registerUser(db, E2E_VIEWER);
  await addMember(db, membership.company.id, owner.id, E2E_VIEWER.email, "viewer");
  console.log(`Seeded ${E2E_VIEWER.email} as a viewer of "${membership.company.name}".`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(closeDb);
