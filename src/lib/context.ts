import "server-only";
import { connection } from "next/server";
import { notFound, redirect } from "next/navigation";
import { getDb, type Executor } from "@/db";
import { getMembership } from "@/lib/auth/members";
import { can } from "@/lib/auth/permissions";
import { getCurrentUser, requireUser } from "@/lib/auth/session";
import { listForeignCurrencies } from "@/lib/currency/currencies";
import { CATALOG_ENABLED } from "@/lib/catalog/enabled";
import { MULTI_CURRENCY_ENABLED } from "@/lib/currency/enabled";
import { listFeatures } from "@/lib/features";
import { INVENTORY_ENABLED } from "@/lib/inventory/enabled";

/** The company's modules, without the ones switched off for everyone (src/lib/inventory/enabled.ts). */
async function enabledFeatures(db: Executor, companyId: number) {
  const features = await listFeatures(db, companyId);
  return INVENTORY_ENABLED ? features : features.filter((f) => f !== "inventory");
}

/** The company's foreign currencies; none while multiple currencies are switched off (src/lib/currency/enabled.ts). */
async function enabledCurrencies(db: Executor, companyId: number) {
  return MULTI_CURRENCY_ENABLED ? listForeignCurrencies(db, companyId) : [];
}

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
    enabledFeatures(db, membership.company.id),
    enabledCurrencies(db, membership.company.id),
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

/** For inventory pages: the ledger context, or a 404 when the company has inventory turned off (always, while the module is switched off). */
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

/** For the product & service pages: the ledger context, or a 404 while the catalog is switched off (src/lib/catalog/enabled.ts). */
export async function catalogContext() {
  const ctx = await ledgerContext();
  if (!CATALOG_ENABLED) notFound();
  return ctx;
}

/** `writeContext()` for catalog pages: the 404 comes first, so a viewer is not told about a page that is not there. */
export async function catalogWriteContext() {
  const ctx = await catalogContext();
  if (!ctx.canWrite) redirect("/view-only");
  return ctx;
}

/** For currency and revaluation pages: the ledger context, or a 404 while multiple currencies are switched off (src/lib/currency/enabled.ts). */
export async function multiCurrencyContext() {
  const ctx = await ledgerContext();
  if (!MULTI_CURRENCY_ENABLED) notFound();
  return ctx;
}

/** `writeContext()` for currency pages: the 404 comes first, as for the catalog. */
export async function multiCurrencyWriteContext() {
  const ctx = await multiCurrencyContext();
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
    enabledFeatures(db, membership.company.id),
    enabledCurrencies(db, membership.company.id),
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
