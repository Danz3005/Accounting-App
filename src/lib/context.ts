import "server-only";
import { connection } from "next/server";
import { notFound, redirect } from "next/navigation";
import { getDb } from "@/db";
import { getMembership } from "@/lib/auth/members";
import { can } from "@/lib/auth/permissions";
import { BANKING_ENABLED } from "@/lib/banking/enabled";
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
    /** May enter and change transactions (`books.write`). Pages use it only to hide what a viewer can't do; server actions do the real check. */
    canWrite: can(membership.role, "books.write"),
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
 * For pages that only enter or change something (new, edit, import...): the
 * ledger context, or the view-only message for a role that can't change the
 * books. No link leads a viewer here; this is for a typed or bookmarked address.
 */
export async function writeContext() {
  const ctx = await ledgerContext();
  if (!ctx.canWrite) redirect("/view-only");
  return ctx;
}

/** `writeContext()` for inventory pages: a 404 when the module is off. */
export async function inventoryWriteContext() {
  const ctx = await writeContext();
  if (!ctx.inventory) notFound();
  return ctx;
}

/** For banking pages: the ledger context, or a 404 while banking is switched off (src/lib/banking/enabled.ts). */
export async function bankingContext() {
  const ctx = await ledgerContext();
  if (!BANKING_ENABLED) notFound();
  return ctx;
}

/** `writeContext()` for banking pages: the 404 comes first, so a viewer is not told about a page that is not there. */
export async function bankingWriteContext() {
  const ctx = await bankingContext();
  if (!ctx.canWrite) redirect("/view-only");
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
