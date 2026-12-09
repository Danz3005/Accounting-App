/**
 * Clears abandoned uploads in every company: files that were started (a
 * pending row and an upload link) but never confirmed. They are marked
 * deleted, with an audit row, and any bytes that reached storage are deleted.
 * Safe to run as often as you like. Put it in cron, e.g. every night at 03:00:
 *
 *   0 3 * * *  cd /path/to/app && npm run files:cleanup
 *
 * By default it clears uploads started more than 24 hours ago. Pass another
 * age in minutes to change that (10 at least, as upload links last 5 minutes):
 * `npm run files:cleanup -- 60` clears uploads older than an hour.
 */
import { and, eq, lt } from "drizzle-orm";
import { closeDb, getDb } from "../src/db";
import { companies, files } from "../src/db/schema";
import { clearAbandonedUploads } from "../src/lib/files";

async function main() {
  const minutes = Number(process.argv[2] ?? 24 * 60);
  if (!Number.isInteger(minutes) || minutes < 10) {
    throw new Error("Give the age in whole minutes, 10 at least (upload links last 5 minutes).");
  }
  const before = new Date(Date.now() - minutes * 60 * 1000);
  const db = getDb();
  const withStale = await db
    .selectDistinct({ id: companies.id, name: companies.name })
    .from(files)
    .innerJoin(companies, eq(companies.id, files.companyId))
    .where(and(eq(files.status, "pending"), lt(files.createdAt, before)));
  let cleared = 0;
  let failed = 0;
  for (const c of withStale) {
    const result = await clearAbandonedUploads(db, c.id, before);
    cleared += result.cleared.length;
    failed += result.failed.length;
    if (result.cleared.length) console.log(`${c.name}: ${result.cleared.length} abandoned upload(s) cleared.`);
    for (const f of result.failed) console.error(`${c.name}: file ${f.id} was not cleared (it stays pending): ${f.message}`);
  }
  console.log(`Abandoned uploads older than ${minutes} minutes: ${cleared} cleared, ${failed} failed.`);
  if (failed) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
