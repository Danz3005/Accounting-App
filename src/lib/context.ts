import "server-only";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getMembership } from "@/lib/auth/members";
import { requireUser } from "@/lib/auth/session";

/**
 * Opens the request's ledger context: defers rendering to request time,
 * requires a signed-in user, and resolves the company they belong to.
 * Users without a company are sent to /welcome.
 */
export async function ledgerContext() {
  await connection();
  const user = await requireUser();
  const db = getDb();
  const membership = await getMembership(db, user.id);
  if (!membership) redirect("/welcome");
  return { db, user, company: membership.company, companyId: membership.company.id, role: membership.role };
}
