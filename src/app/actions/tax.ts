"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createTaxCode, updateTaxCode } from "@/lib/tax/codes";
import { asMember } from "./member";
import { toState, type ActionState } from "./state";

// Tax codes. Every action re-checks the session and membership through
// asMember. Which taxes the company charges is for owners and accountants
// (`accounting.settings`); picking a code on
// a document is day-to-day bookkeeping.

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

/** Adds a tax code (taxCodeId null) or changes one. */
export async function saveTaxCodeAction(taxCodeId: number | null, _: ActionState, form: FormData): Promise<ActionState> {
  const input = { code: text(form, "code"), name: text(form, "name"), rate: text(form, "rate") };
  try {
    await asMember(async ({ db, companyId }) => {
      if (taxCodeId) await updateTaxCode(db, companyId, taxCodeId, { ...input, isActive: form.get("isActive") === "on" });
      else await createTaxCode(db, companyId, input);
    }, "accounting.settings");
  } catch (err) {
    return { ...toState(err), values: input };
  }
  revalidatePath("/", "layout");
  if (taxCodeId) redirect("/settings/tax-codes");
  return { ok: true };
}
