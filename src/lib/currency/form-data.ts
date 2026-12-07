import "server-only";
import type { Executor } from "@/db";
import type { FxData } from "@/components/rate-field";
import { rateTable } from "./rates";

/**
 * What forms need to work with foreign currencies: the base currency, the
 * company's foreign currencies and the rate table. Undefined for a
 * single-currency company, so nothing extra is rendered.
 */
export async function fxFormData(
  db: Executor,
  ctx: { companyId: number; company: { baseCurrency: string }; foreignCurrencies: string[] },
): Promise<FxData | undefined> {
  if (ctx.foreignCurrencies.length === 0) return undefined;
  return { base: ctx.company.baseCurrency, foreign: ctx.foreignCurrencies, rates: await rateTable(db, ctx.companyId) };
}
