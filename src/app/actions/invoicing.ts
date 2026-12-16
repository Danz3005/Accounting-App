"use server";

import { afterSave } from "@/lib/after-save";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  createCustomer,
  createInvoice,
  deleteInvoiceDraft,
  issueInvoice,
  recordPayment,
  updateCustomer,
  updateInvoiceDraft,
  updateInvoiceSettings,
  voidInvoice,
  voidPayment,
  type CustomerInput,
  type InvoiceInput,
  type PaymentInput,
} from "@/lib/invoicing";
import { asMember } from "./member";
import { toState, type ActionState, type CreatedCustomer, type CustomerFormState } from "./state";

// Every action re-checks the session and membership through asMember.

function revalidateBooks() {
  revalidatePath("/", "layout");
}

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

function customerFromForm(form: FormData): CustomerInput {
  return {
    name: text(form, "name"),
    email: text(form, "email"),
    phone: text(form, "phone"),
    address: text(form, "address"),
    taxId: text(form, "taxId"),
    // Not on the form (single-currency company, or fixed once they have documents): unchanged.
    currency: form.has("currency") ? text(form, "currency") : undefined,
  };
}

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------

/** `returnTo` lets the invoice form add a customer and come straight back. */
export async function createCustomerAction(_: ActionState, form: FormData): Promise<ActionState> {
  const input = customerFromForm(form);
  let id: number;
  try {
    id = (await asMember(({ db, companyId }) => createCustomer(db, companyId, input))).id;
  } catch (err) {
    return { ...toState(err), values: input as Record<string, string> };
  }
  revalidateBooks();
  afterSave(form, text(form, "returnTo") === "invoice" ? `/invoices/new?customer=${id}` : "/customers");
}

/**
 * The invoice form's "+ New customer" side panel: saves the customer and hands it back instead of
 * leaving the page, so the invoice keeps everything typed on it and can select them at once.
 */
export async function createCustomerInPlaceAction(_: CustomerFormState, form: FormData): Promise<CustomerFormState> {
  const input = customerFromForm(form);
  let customer: CreatedCustomer;
  try {
    const saved = await asMember(({ db, companyId }) => createCustomer(db, companyId, input));
    customer = { id: saved.id, name: saved.name, currency: saved.currency ?? null };
  } catch (err) {
    return { ...toState(err), values: input as Record<string, string> };
  }
  revalidateBooks();
  return { ok: true, customer };
}

export async function updateCustomerAction(customerId: number, _: ActionState, form: FormData): Promise<ActionState> {
  const input = customerFromForm(form);
  try {
    await asMember(({ db, companyId }) =>
      updateCustomer(db, companyId, customerId, { ...input, isActive: form.get("isActive") === "on" }),
    );
  } catch (err) {
    return { ...toState(err), values: input as Record<string, string> };
  }
  revalidateBooks();
  redirect("/customers");
}

// ---------------------------------------------------------------------------
// Invoices
// ---------------------------------------------------------------------------

/** Create or update a draft. The submit button decides: intent=draft or intent=issue. */
export async function saveInvoiceAction(
  invoiceId: number | null,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const issue = form.get("intent") === "issue";
  let id: number;
  try {
    const input = JSON.parse(text(form, "payload") || "{}") as InvoiceInput;
    const saved = await asMember(({ db, companyId }) =>
      invoiceId
        ? updateInvoiceDraft(db, companyId, invoiceId, input, { issue })
        : createInvoice(db, companyId, input, { issue }),
    );
    id = saved.id;
  } catch (err) {
    if (err instanceof SyntaxError) return { error: "The form could not be read. Please try again." };
    return toState(err);
  }
  revalidateBooks();
  // From the pop-up over the list: a draft goes back to the list, an issued invoice opens. Replace, so Back
  // doesn't reopen the pop-up with an empty form.
  afterSave(form, `/invoices/${id}`, issue ? `/invoices/${id}` : "/invoices");
}

export async function issueInvoiceAction(invoiceId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => issueInvoice(db, companyId, invoiceId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function deleteInvoiceDraftAction(invoiceId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => deleteInvoiceDraft(db, companyId, invoiceId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  redirect("/invoices");
}

export async function voidInvoiceAction(invoiceId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => voidInvoice(db, companyId, invoiceId, { date: text(form, "date") }));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function updateInvoiceSettingsAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) =>
      updateInvoiceSettings(db, companyId, {
        receivableAccountId: Number(form.get("receivableAccountId")) || null,
        salesTaxAccountId: Number(form.get("salesTaxAccountId")) || null,
        defaultDepositAccountId: Number(form.get("defaultDepositAccountId")) || null,
      }),
    );
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Customer payments
// ---------------------------------------------------------------------------

export async function recordPaymentAction(_: ActionState, form: FormData): Promise<ActionState> {
  let paymentId: number;
  try {
    const input = JSON.parse(text(form, "payload") || "{}") as PaymentInput;
    paymentId = (await asMember(({ db, companyId }) => recordPayment(db, companyId, input))).id;
  } catch (err) {
    if (err instanceof SyntaxError) return { error: "The form could not be read. Please try again." };
    return toState(err);
  }
  revalidateBooks();
  afterSave(form, `/payments/${paymentId}`);
}

export async function voidPaymentAction(paymentId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => voidPayment(db, companyId, paymentId, { date: text(form, "date") }));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}
