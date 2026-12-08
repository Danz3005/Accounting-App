import "server-only";
import { connection } from "next/server";
import { notFound, redirect } from "next/navigation";
import { getDb } from "@/db";
import { getMembership } from "@/lib/auth/members";
import { getCurrentUser, requireUser } from "@/lib/auth/session";
import { listForeignCurrencies } from "@/lib/currency/currencies";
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
  const [features, foreignCurrencies] = await Promise.all([
    listFeatures(db, membership.company.id),
    listForeignCurrencies(db, membership.company.id),
  ]);
  return {
    db,
    user,
    company: membership.company,
    companyId: membership.company.id,
    role: membership.role,
    features,
    inventory: features.includes("inventory"),
    /** Foreign currencies the company uses; empty for a single-currency company (nothing extra is shown). */
    foreignCurrencies,
    multiCurrency: foreignCurrencies.length > 0,
  };
}

/** For inventory pages: the ledger context, or a 404 when the company has inventory turned off. */
export async function inventoryContext() {
  const ctx = await ledgerContext();
  if (!ctx.inventory) notFound();
  return ctx;
}

/**
 * What the navigation shows: the enabled features, and whether the company
 * uses a foreign currency. Empty when signed out or without a company (never redirects).
 */
export async function navState() {
  await connection();
  const user = await getCurrentUser();
  if (!user) return { features: [], multiCurrency: false };
  const db = getDb();
  const membership = await getMembership(db, user.id);
  if (!membership) return { features: [], multiCurrency: false };
  const [features, foreign] = await Promise.all([
    listFeatures(db, membership.company.id),
    listForeignCurrencies(db, membership.company.id),
  ]);
  return { features, multiCurrency: foreign.length > 0 };
}

/**
 * The signed-in user's role in their company, for the layout (never redirects):
 * undefined when signed out or without a company.
 */
export async function currentRole() {
  await connection();
  const user = await getCurrentUser();
  if (!user) return undefined;
  return (await getMembership(getDb(), user.id))?.role;
}
