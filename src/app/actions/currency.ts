"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  addCurrency,
  deleteRate,
  postRevaluation,
  removeCurrency,
  setRate,
  updateFxAccounts,
  voidRevaluation,
} from "@/lib/currency";
import { MULTI_CURRENCY_ENABLED, MULTI_CURRENCY_OFF_MESSAGE } from "@/lib/currency/enabled";
import { LedgerError } from "@/lib/ledger/errors";
import { asMember as asAnyMember } from "./member";
import { toState, type ActionState } from "./state";

// Currencies, the rate table and revaluation. Every action re-checks the
// session and membership through asMember. Which currencies the company uses
// and where exchange differences post is for owners and accountants; rates and revaluation
// are day-to-day bookkeeping. Every action is refused while multiple
// currencies are switched off (src/lib/currency/enabled.ts).

const asMember: typeof asAnyMember = async (fn, permission) => {
  if (!MULTI_CURRENCY_ENABLED) throw new LedgerError("FEATURE_DISABLED", MULTI_CURRENCY_OFF_MESSAGE);
  return asAnyMember(fn, permission);
};

function revalidateBooks() {
  revalidatePath("/", "layout");
}

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

export async function addCurrencyAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(async ({ db, companyId }) => {
      await addCurrency(db, companyId, text(form, "currency"));
    }, "accounting.settings");
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function removeCurrencyAction(currency: string, _: ActionState): Promise<ActionState> {
  try {
    await asMember(async ({ db, companyId }) => {
      await removeCurrency(db, companyId, currency);
    }, "accounting.settings");
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function updateFxAccountsAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(async ({ db, companyId }) => {
      await updateFxAccounts(db, companyId, {
        fxGainLossAccountId: Number(form.get("fxGainLossAccountId")) || 0,
        fxUnrealisedAccountId: Number(form.get("fxUnrealisedAccountId")) || 0,
      });
    }, "accounting.settings");
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function setRateAction(_: ActionState, form: FormData): Promise<ActionState> {
  const input = { currency: text(form, "currency"), date: text(form, "date"), rate: text(form, "rate") };
  try {
    await asMember(({ db, companyId }) => setRate(db, companyId, input));
  } catch (err) {
    return { ...toState(err), values: input };
  }
  revalidateBooks();
  // Keep the currency and date for the next rate; the rate itself is cleared.
  return { ok: true, values: { currency: input.currency, date: input.date, rate: "" } };
}

export async function deleteRateAction(rateId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => deleteRate(db, companyId, rateId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function postRevaluationAction(_: ActionState, form: FormData): Promise<ActionState> {
  let id: number;
  try {
    id = (
      await asMember(({ db, companyId }) =>
        postRevaluation(db, companyId, { date: text(form, "date"), notes: text(form, "notes") }),
      )
    ).id;
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  redirect(`/revaluation/${id}`);
}

export async function voidRevaluationAction(revaluationId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => voidRevaluation(db, companyId, revaluationId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}
