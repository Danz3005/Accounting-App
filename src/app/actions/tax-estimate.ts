"use server";

import { revalidatePath } from "next/cache";
import { RELIEFS, saveTaxEstimate, type EstimateInputs } from "@/lib/tax-estimate";
import { asMember } from "./member";
import { toState, type ActionState } from "./state";

// The tax & zakat estimate keeps what was typed for a year. It posts nothing,
// but it is still the company's data: the session and membership are
// re-checked, and a viewer can't save.

export async function saveTaxEstimateAction(year: number, _: ActionState, form: FormData): Promise<ActionState> {
  const text = (key: string) => String(form.get(key) ?? "");
  const inputs: EstimateInputs = {
    zakatRate: text("zakatRate"),
    taxCharged: text("taxCharged"),
    zakatPaid: text("zakatPaid"),
    reliefs: Object.fromEntries(RELIEFS.filter((r) => r.kind !== "fixed").map((r) => [r.key, text(`relief.${r.key}`)])),
  };
  try {
    await asMember(({ db, companyId }) => saveTaxEstimate(db, companyId, year, inputs));
  } catch (err) {
    return toState(err);
  }
  revalidatePath("/reports/tax-zakat");
  return { ok: true };
}
