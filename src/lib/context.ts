import "server-only";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getDefaultCompany } from "@/lib/ledger";

/**
 * Opens the request's ledger context: defers rendering to request time (no
 * database access during the build) and resolves the current company.
 * The UI is single-company for now; sends you to /setup if none exists.
 */
export async function ledgerContext() {
  await connection();
  const db = getDb();
  const company = await getDefaultCompany(db);
  if (!company) redirect("/setup");
  return { db, company, companyId: company.id };
}
