"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  createOpeningBalanceAccount,
  createOpeningDocument,
  postOpeningBalances,
  setOpeningBalanceAccount,
  voidOpeningBalances,
  type OpeningBalancesInput,
  type OpeningDocumentInput,
} from "@/lib/opening";
import { asMember } from "./member";
import { toState, type ActionState } from "./state";

// Opening balances: what is brought over from another system. Every action
// re-checks the session and membership through asMember.

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

function revalidateBooks() {
  revalidatePath("/", "layout");
}

/** Chooses the equity account opening figures are balanced against, or adds one (accountId "new"). */
export async function setOpeningAccountAction(_: ActionState, form: FormData): Promise<ActionState> {
  const choice = text(form, "accountId");
  try {
    await asMember(({ db, companyId }) =>
      choice === "new" ? createOpeningBalanceAccount(db, companyId) : setOpeningBalanceAccount(db, companyId, Number(choice) || 0),
    );
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

/** Posts the account balances as one journal entry. */
export async function postOpeningBalancesAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const input = JSON.parse(text(form, "payload") || "{}") as OpeningBalancesInput;
    await asMember(({ db, companyId }) => postOpeningBalances(db, companyId, input));
  } catch (err) {
    if (err instanceof SyntaxError) return { error: "The form could not be read. Please try again." };
    return toState(err);
  }
  revalidateBooks();
  redirect("/settings/opening-balances");
}

export async function voidOpeningBalancesAction(id: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => voidOpeningBalances(db, companyId, id, { date: text(form, "date") }));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

/** Adds one unpaid invoice or bill, or one unused credit, from the old system. intent=another opens a fresh form. */
export async function createOpeningDocumentAction(_: ActionState, form: FormData): Promise<ActionState> {
  const input: OpeningDocumentInput = {
    kind: text(form, "kind") as OpeningDocumentInput["kind"],
    partyId: Number(form.get("partyId")) || 0,
    date: text(form, "date"),
    dueDate: text(form, "dueDate") || null,
    reference: text(form, "reference"),
    amount: text(form, "amount"),
    exchangeRate: text(form, "exchangeRate") || null,
    notes: text(form, "notes"),
  };
  try {
    await asMember(({ db, companyId }) => createOpeningDocument(db, companyId, input));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  if (form.get("intent") === "another") {
    // A fresh form that keeps who it is for and the date; `added` remounts it and shows the confirmation.
    const added = (Number(form.get("added")) || 0) + 1;
    redirect(`/settings/opening-balances/new?kind=${input.kind}&party=${input.partyId}&date=${input.date}&added=${added}`);
  }
  redirect("/settings/opening-balances");
}
