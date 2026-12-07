import "server-only";
import type { Executor } from "@/db";
import { listTaxCodes } from "@/lib/tax/codes";
import type { TaxCodeOption } from "@/components/tax-select";

/** The company's tax codes as the document and item forms pick them (inactive ones included, for lines that have them). */
export async function taxCodeOptions(db: Executor, companyId: number): Promise<TaxCodeOption[]> {
  const codes = await listTaxCodes(db, companyId);
  return codes.map(({ id, code, name, rate, isActive }) => ({ id, code, name, rate, isActive }));
}
