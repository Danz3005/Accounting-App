import "server-only";
import { connection } from "next/server";
import { notFound, redirect } from "next/navigation";
import { getDb } from "@/db";
import { getMembership } from "@/lib/auth/members";
import { getCurrentUser, requireUser } from "@/lib/auth/session";
import { listFeatures } from "@/lib/features";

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
  const features = await listFeatures(db, membership.company.id);
  return {
    db,
    user,
    company: membership.company,
    companyId: membership.company.id,
    role: membership.role,
    features,
    inventory: features.includes("inventory"),
  };
}

/** For inventory pages: the ledger context, or a 404 when the company has inventory turned off. */
export async function inventoryContext() {
  const ctx = await ledgerContext();
  if (!ctx.inventory) notFound();
  return ctx;
}

/** Enabled features for the navigation; empty when signed out or without a company (never redirects). */
export async function navFeatures() {
  await connection();
  const user = await getCurrentUser();
  if (!user) return [];
  const db = getDb();
  const membership = await getMembership(db, user.id);
  return membership ? listFeatures(db, membership.company.id) : [];
}
