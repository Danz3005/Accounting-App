"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { AuthError } from "@/lib/auth/errors";
import { createTaxCode, updateTaxCode } from "@/lib/tax/codes";
import { asMember } from "./member";
import { toState, type ActionState } from "./state";

// Tax codes. Every action re-checks the session and membership through
// asMember. Which taxes the company charges is for owners; picking a code on
// a document is day-to-day bookkeeping.

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

/** Adds a tax code (taxCodeId null) or changes one. */
export async function saveTaxCodeAction(taxCodeId: number | null, _: ActionState, form: FormData): Promise<ActionState> {
  const input = { code: text(form, "code"), name: text(form, "name"), rate: text(form, "rate") };
  try {
    await asMember(async ({ db, companyId, role }) => {
      if (role !== "owner") throw new AuthError("FORBIDDEN", "Only owners can change the company's tax codes.");
      if (taxCodeId) await updateTaxCode(db, companyId, taxCodeId, { ...input, isActive: form.get("isActive") === "on" });
      else await createTaxCode(db, companyId, input);
    });
  } catch (err) {
    return { ...toState(err), values: input };
  }
  revalidatePath("/", "layout");
  if (taxCodeId) redirect("/settings/tax-codes");
  return { ok: true };
}
