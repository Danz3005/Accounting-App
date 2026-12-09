/**
 * Fills a user's company in the DEV database with the demo data of
 * `scripts/demo-data.ts`: about six months of realistic activity (June to
 * early December 2026), so the app can be tried with real-looking books.
 *
 *   npm run db:seed-demo -- you@example.com
 *
 * Run it again after an update: it adds only the parts the company does not
 * have yet, and nothing when everything is there. The company needs the
 * inventory module on, with its accounts set.
 */
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "../src/db";
import { companyMembers, users } from "../src/db/schema";
import { seedDemo } from "./demo-data";

async function main() {
  const email = (process.argv[2] ?? "").trim().toLowerCase();
  if (!email) throw new Error("Usage: npm run db:seed-demo -- <user email>");
  const db = getDb();

  const [user] = await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.email, email));
  if (!user) throw new Error(`No user ${email} in ${process.env.DB_NAME}.`);
  const memberships = await db
    .select({ companyId: companyMembers.companyId })
    .from(companyMembers)
    .where(eq(companyMembers.userId, user.id));
  if (memberships.length === 0) throw new Error(`${email} has no company yet.`);
  const companyId = memberships[0].companyId;

  const { added } = await seedDemo(db, companyId, { userId: user.id, email: user.email });
  if (added.length === 0) {
    console.log(`Company ${companyId} already has the demo data. Nothing to do.`);
  } else if (added.includes("books")) {
    console.log(`Demo data added to company ${companyId} for ${email}.`);
  } else {
    console.log(`The missing demo data was added to company ${companyId} for ${email}: ${added.join(", ")}.`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(closeDb);
