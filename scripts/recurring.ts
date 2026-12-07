/**
 * Creates the draft invoices that recurring schedules owe up to today, for
 * every company. Safe to run as often as you like (a run date is never
 * created twice). Put it in cron, e.g. every morning at 06:00:
 *
 *   0 6 * * *  cd /path/to/app && npm run recurring
 *
 * Drafts post nothing; someone reviews and issues them in the app.
 */
import { and, eq, lte } from "drizzle-orm";
import { closeDb, getDb } from "../src/db";
import { companies, recurringInvoices } from "../src/db/schema";
import { todayIso } from "../src/lib/dates";
import { createDueInvoices } from "../src/lib/invoicing/recurring";

async function main() {
  const db = getDb();
  const today = process.argv[2] ?? todayIso();
  const due = await db
    .selectDistinct({ id: companies.id, name: companies.name })
    .from(recurringInvoices)
    .innerJoin(companies, eq(companies.id, recurringInvoices.companyId))
    .where(and(eq(recurringInvoices.status, "active"), lte(recurringInvoices.nextDate, today)));
  let created = 0;
  let failed = 0;
  for (const c of due) {
    const result = await createDueInvoices(db, c.id, today);
    created += result.created.length;
    failed += result.failed.length;
    for (const f of result.failed) console.error(`${c.name}: "${f.name}" was not run: ${f.message}`);
    if (result.created.length) console.log(`${c.name}: ${result.created.length} draft invoice(s) created.`);
  }
  console.log(`Recurring invoices for ${today}: ${created} created, ${failed} schedule(s) failed.`);
  if (failed) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
