"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { LedgerError } from "@/lib/ledger";
import {
  applySupplierCredit,
  createSupplierCredit,
  deleteSupplierCreditDraft,
  parseSupplierCreditSource,
  postSupplierCredit,
  recordSupplierRefund,
  updateSupplierCreditDraft,
  voidSupplierCredit,
  voidSupplierRefund,
  type ApplySupplierCreditInput,
  type SupplierCreditInput,
  type SupplierRefundInput,
} from "@/lib/purchasing";
import { afterSave } from "@/lib/after-save";
import { asMember } from "./member";
import { toState, type ActionState } from "./state";

// Supplier credit notes and supplier credit (apply to bills, refund). Every
// action re-checks the session and membership through asMember.

function revalidateBooks() {
  revalidatePath("/", "layout");
}

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

function payload<T>(form: FormData): T {
  return JSON.parse(text(form, "payload") || "{}") as T;
}

function fail(err: unknown): ActionState {
  if (err instanceof SyntaxError) return { error: "The form could not be read. Please try again." };
  return toState(err);
}

// ---------------------------------------------------------------------------
// Supplier credit notes
// ---------------------------------------------------------------------------

/** Create or update a draft supplier credit note. intent=post also posts it. */
export async function saveSupplierCreditAction(creditId: number | null, _: ActionState, form: FormData): Promise<ActionState> {
  const post = form.get("intent") === "post";
  let id: number;
  try {
    const input = payload<SupplierCreditInput>(form);
    const saved = await asMember(({ db, companyId }) =>
      creditId
        ? updateSupplierCreditDraft(db, companyId, creditId, input, { post })
        : createSupplierCredit(db, companyId, input, { post }),
    );
    id = saved.id;
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  afterSave(form, `/supplier-credits/${id}`, post ? `/supplier-credits/${id}` : "/supplier-credits");
}

export async function postSupplierCreditAction(creditId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => postSupplierCredit(db, companyId, creditId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function deleteSupplierCreditDraftAction(creditId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => deleteSupplierCreditDraft(db, companyId, creditId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  redirect("/supplier-credits");
}

export async function voidSupplierCreditAction(creditId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => voidSupplierCredit(db, companyId, creditId, { date: text(form, "date") }));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Supplier credit
// ---------------------------------------------------------------------------

function sourceFrom(form: FormData) {
  const source = parseSupplierCreditSource(text(form, "source"));
  if (!source) throw new LedgerError("VALIDATION", "Choose the credit to use.");
  return source;
}

/** Applies a supplier payment's or credit note's unused credit to open bills. */
export async function applySupplierCreditAction(supplierId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    const source = sourceFrom(form);
    const input = payload<ApplySupplierCreditInput>(form);
    await asMember(({ db, companyId }) => applySupplierCredit(db, companyId, source, input));
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  redirect(`/suppliers/${supplierId}`);
}

/** Money a supplier paid back out of unused credit. */
export async function recordSupplierRefundAction(_: ActionState, form: FormData): Promise<ActionState> {
  let id: number;
  try {
    const source = sourceFrom(form);
    const input: SupplierRefundInput = {
      refundDate: text(form, "refundDate"),
      depositAccountId: Number(form.get("depositAccountId")) || 0,
      method: text(form, "method") as SupplierRefundInput["method"],
      reference: text(form, "reference"),
      notes: text(form, "notes"),
      amount: text(form, "amount"),
      // Foreign-currency suppliers: one of the two, depending on the account's currency.
      exchangeRate: text(form, "exchangeRate") || null,
      baseAmount: text(form, "baseAmount") || null,
    };
    id = (await asMember(({ db, companyId }) => recordSupplierRefund(db, companyId, source, input))).id;
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  redirect(`/supplier-refunds/${id}`);
}

export async function voidSupplierRefundAction(refundId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => voidSupplierRefund(db, companyId, refundId, { date: text(form, "date") }));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}
