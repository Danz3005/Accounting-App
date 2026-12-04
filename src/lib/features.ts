import { and, eq } from "drizzle-orm";
import type { Executor } from "@/db";
import { companyFeatures, type Feature } from "@/db/schema";
import { LedgerError } from "@/lib/ledger/errors";

/**
 * Optional modules per company. The core ledger, invoicing and the product &
 * service catalog are always on; modules like inventory are switched on by
 * an owner in Settings → Features.
 */
export const FEATURE_LABELS: Record<Feature, string> = {
  inventory: "Inventory",
};

export async function listFeatures(db: Executor, companyId: number): Promise<Feature[]> {
  const rows = await db
    .select({ feature: companyFeatures.feature })
    .from(companyFeatures)
    .where(eq(companyFeatures.companyId, companyId));
  return rows.map((r) => r.feature);
}

export async function hasFeature(db: Executor, companyId: number, feature: Feature): Promise<boolean> {
  const [row] = await db
    .select({ feature: companyFeatures.feature })
    .from(companyFeatures)
    .where(and(eq(companyFeatures.companyId, companyId), eq(companyFeatures.feature, feature)));
  return Boolean(row);
}

export async function requireFeature(db: Executor, companyId: number, feature: Feature): Promise<void> {
  if (!(await hasFeature(db, companyId, feature))) {
    throw new LedgerError(
      "FEATURE_DISABLED",
      `${FEATURE_LABELS[feature]} is turned off for this company. An owner can turn it on in Settings → Features.`,
    );
  }
}
