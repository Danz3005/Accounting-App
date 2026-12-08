import "server-only";
import type { Executor } from "@/db";
import { activeLocationOptions, stockItemOptions } from "../inventory/form-data";

/**
 * What a supplier credit note form needs to send goods back from stock: the
 * stocked items (those a draft already names stay listed even if inactive)
 * and the active locations. Empty with Inventory off, so the form shows
 * nothing new.
 */
export async function returnFormData(ctx: { db: Executor; companyId: number; inventory: boolean }, lines: Array<{ itemId?: number | null }> = []) {
  if (!ctx.inventory) return { stockItems: [], locations: [] };
  const named = lines.map((l) => l.itemId).filter((v): v is number => Boolean(v));
  const [stockItems, locations] = await Promise.all([
    stockItemOptions(ctx.db, ctx.companyId, named),
    activeLocationOptions(ctx.db, ctx.companyId),
  ]);
  return { stockItems, locations };
}
