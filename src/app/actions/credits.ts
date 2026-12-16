"use server";

import { afterSave } from "@/lib/after-save";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  applyCredit,
  createCreditNote,
  createDueInvoices,
  createRecurring,
  deleteCreditNoteDraft,
  deleteRecurring,
  emailDocument,
  issueCreditNote,
  parseCreditSource,
  recordRefund,
  setRecurringPaused,
  updateCreditNoteDraft,
  updateRecurring,
  voidCreditNote,
  voidRefund,
  type ApplyCreditInput,
  type CreditNoteInput,
  type EmailDocument,
  type RecurringInput,
  type RefundInput,
} from "@/lib/invoicing";
import { todayIso } from "@/lib/dates";
import { LedgerError } from "@/lib/ledger";
import { asMember } from "./member";
import { toState, type ActionState } from "./state";

// Credit notes, customer credit (apply and refund), recurring invoices and
// emailing documents. Every action re-checks the session and membership
// through asMember.

function revalidateBooks() {
  revalidatePath("/", "layout");
}

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

function payload<T>(form: FormData): T {
  return JSON.parse(text(form, "payload") || "{}") as T;
}

const unreadable = { error: "The form could not be read. Please try again." };

// ---------------------------------------------------------------------------
// Credit notes
// ---------------------------------------------------------------------------

/** Create or update a draft credit note. intent=issue also issues it. */
export async function saveCreditNoteAction(creditNoteId: number | null, _: ActionState, form: FormData): Promise<ActionState> {
  const issue = form.get("intent") === "issue";
  let id: number;
  try {
    const input = payload<CreditNoteInput>(form);
    const saved = await asMember(({ db, companyId }) =>
      creditNoteId
        ? updateCreditNoteDraft(db, companyId, creditNoteId, input, { issue })
        : createCreditNote(db, companyId, input, { issue }),
    );
    id = saved.id;
  } catch (err) {
    if (err instanceof SyntaxError) return unreadable;
    return toState(err);
  }
  revalidateBooks();
  afterSave(form, `/credit-notes/${id}`, issue ? `/credit-notes/${id}` : "/credit-notes");
}

export async function issueCreditNoteAction(creditNoteId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => issueCreditNote(db, companyId, creditNoteId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function deleteCreditNoteDraftAction(creditNoteId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => deleteCreditNoteDraft(db, companyId, creditNoteId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  redirect("/credit-notes");
}

export async function voidCreditNoteAction(creditNoteId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => voidCreditNote(db, companyId, creditNoteId, { date: text(form, "date") }));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Customer credit
// ---------------------------------------------------------------------------

function sourceFrom(form: FormData) {
  const source = parseCreditSource(text(form, "source"));
  if (!source) throw new LedgerError("VALIDATION", "Choose the credit to use.");
  return source;
}

/** Applies a payment's or credit note's unused credit to open invoices. */
export async function applyCreditAction(customerId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    const source = sourceFrom(form);
    const input = payload<ApplyCreditInput>(form);
    await asMember(({ db, companyId }) => applyCredit(db, companyId, source, input));
  } catch (err) {
    if (err instanceof SyntaxError) return unreadable;
    return toState(err);
  }
  revalidateBooks();
  redirect(`/customers/${customerId}`);
}

export async function recordRefundAction(_: ActionState, form: FormData): Promise<ActionState> {
  let id: number;
  try {
    const source = sourceFrom(form);
    const input: RefundInput = {
      refundDate: text(form, "refundDate"),
      paidFromAccountId: Number(form.get("paidFromAccountId")) || 0,
      method: text(form, "method") as RefundInput["method"],
      reference: text(form, "reference"),
      notes: text(form, "notes"),
      amount: text(form, "amount"),
      // Foreign-currency customers: one of the two, depending on the account's currency.
      exchangeRate: text(form, "exchangeRate") || null,
      baseAmount: text(form, "baseAmount") || null,
    };
    id = (await asMember(({ db, companyId }) => recordRefund(db, companyId, source, input))).id;
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  redirect(`/refunds/${id}`);
}

export async function voidRefundAction(refundId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => voidRefund(db, companyId, refundId, { date: text(form, "date") }));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Recurring invoices
// ---------------------------------------------------------------------------

export async function saveRecurringAction(scheduleId: number | null, _: ActionState, form: FormData): Promise<ActionState> {
  let id: number;
  try {
    const input = payload<RecurringInput>(form);
    const saved = await asMember(({ db, companyId }) =>
      scheduleId ? updateRecurring(db, companyId, scheduleId, input) : createRecurring(db, companyId, input),
    );
    id = saved.id;
  } catch (err) {
    if (err instanceof SyntaxError) return unreadable;
    return toState(err);
  }
  revalidateBooks();
  afterSave(form, `/invoices/recurring/${id}`, "/invoices/recurring");
}

export async function setRecurringPausedAction(scheduleId: number, paused: boolean, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => setRecurringPaused(db, companyId, scheduleId, paused, todayIso()));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function deleteRecurringAction(scheduleId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => deleteRecurring(db, companyId, scheduleId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  redirect("/invoices/recurring");
}

/** Creates the drafts due up to today (one schedule, or all of them). */
export async function createDueInvoicesAction(scheduleId: number | null, _: ActionState): Promise<ActionState> {
  let message: string;
  try {
    const result = await asMember(({ db, companyId }) =>
      createDueInvoices(db, companyId, todayIso(), scheduleId ? { scheduleId } : {}),
    );
    const n = result.created.length;
    message = n === 0 ? "No invoices were due." : `Created ${n} draft invoice${n === 1 ? "" : "s"} to review.`;
    if (result.failed.length) {
      return {
        error: `${message} ${result.failed.map((f) => `"${f.name}" failed: ${f.message}`).join(" ")}`,
      };
    }
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true, values: { message } };
}

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

export async function emailDocumentAction(document: EmailDocument, _: ActionState, form: FormData): Promise<ActionState> {
  const values = { to: text(form, "to"), subject: text(form, "subject"), message: text(form, "message") };
  try {
    const sent = await asMember(({ db, companyId }) => emailDocument(db, companyId, document, values));
    revalidateBooks();
    return { ok: true, values: { ...values, message: values.message, sentTo: sent.to.join(", ") } };
  } catch (err) {
    // A failed attempt is logged too, so refresh the history either way.
    if (err instanceof LedgerError && err.code === "EMAIL_FAILED") revalidateBooks();
    return { ...toState(err), values };
  }
}
