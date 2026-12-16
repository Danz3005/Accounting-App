"use server";

import { afterSave } from "@/lib/after-save";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  createBill,
  createSupplier,
  deleteBillDraft,
  postBill,
  recordSupplierPayment,
  updateBillDraft,
  updatePurchaseSettings,
  updateSupplier,
  voidBill,
  voidSupplierPayment,
  type BillInput,
  type SupplierInput,
  type SupplierPaymentInput,
} from "@/lib/purchasing";
import { INVENTORY_ENABLED } from "@/lib/inventory/enabled";
import { asMember } from "./member";
import { toState, type ActionState, type CreatedSupplier, type SupplierFormState } from "./state";

// Every action re-checks the session and membership through asMember.

function revalidateBooks() {
  revalidatePath("/", "layout");
}

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

function fail(err: unknown): ActionState {
  if (err instanceof SyntaxError) return { error: "The form could not be read. Please try again." };
  return toState(err);
}

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------

function supplierFromForm(form: FormData): SupplierInput {
  return {
    name: text(form, "name"),
    email: text(form, "email"),
    phone: text(form, "phone"),
    address: text(form, "address"),
    taxId: text(form, "taxId"),
    paymentTermsDays: text(form, "paymentTermsDays"),
    // Not on the form (single-currency company, or fixed once they have documents): unchanged.
    currency: form.has("currency") ? text(form, "currency") : undefined,
  };
}

/** `returnTo` lets the bill and receipt forms add a supplier and come straight back. */
export async function createSupplierAction(_: ActionState, form: FormData): Promise<ActionState> {
  const input = supplierFromForm(form);
  let supplierId: number;
  try {
    supplierId = (await asMember(({ db, companyId }) => createSupplier(db, companyId, input))).id;
  } catch (err) {
    return { ...fail(err), values: input as Record<string, string> };
  }
  revalidateBooks();
  const returnTo = text(form, "returnTo");
  afterSave(
    form,
    returnTo === "receipt" && INVENTORY_ENABLED
      ? `/inventory/receipts/new?supplier=${supplierId}`
      : returnTo === "bill"
        ? `/bills/new?supplier=${supplierId}`
        : "/suppliers",
  );
}

/**
 * The bill form's "+ New supplier" side panel: saves the supplier and hands it back instead of
 * leaving the page, so the bill keeps everything typed on it and can select them at once.
 */
export async function createSupplierInPlaceAction(_: SupplierFormState, form: FormData): Promise<SupplierFormState> {
  const input = supplierFromForm(form);
  let supplier: CreatedSupplier;
  try {
    const saved = await asMember(({ db, companyId }) => createSupplier(db, companyId, input));
    supplier = {
      id: saved.id,
      name: saved.name,
      paymentTermsDays: saved.paymentTermsDays,
      currency: saved.currency ?? null,
    };
  } catch (err) {
    return { ...fail(err), values: input as Record<string, string> };
  }
  revalidateBooks();
  return { ok: true, supplier };
}

export async function updateSupplierAction(supplierId: number, _: ActionState, form: FormData): Promise<ActionState> {
  const input = supplierFromForm(form);
  try {
    await asMember(({ db, companyId }) =>
      updateSupplier(db, companyId, supplierId, { ...input, isActive: form.get("isActive") === "on" }),
    );
  } catch (err) {
    return { ...fail(err), values: input as Record<string, string> };
  }
  revalidateBooks();
  redirect(`/suppliers/${supplierId}`);
}

// ---------------------------------------------------------------------------
// Bills
// ---------------------------------------------------------------------------

/** Create or update a draft. The submit button decides: intent=draft or intent=post. */
export async function saveBillAction(billId: number | null, _: ActionState, form: FormData): Promise<ActionState> {
  const post = form.get("intent") === "post";
  let id: number;
  try {
    const input = JSON.parse(text(form, "payload") || "{}") as BillInput;
    const saved = await asMember(({ db, companyId }) =>
      billId ? updateBillDraft(db, companyId, billId, input, { post }) : createBill(db, companyId, input, { post }),
    );
    id = saved.id;
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  afterSave(form, `/bills/${id}`, post ? `/bills/${id}` : "/bills");
}

export async function postBillAction(billId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => postBill(db, companyId, billId));
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function deleteBillDraftAction(billId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => deleteBillDraft(db, companyId, billId));
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  redirect("/bills");
}

export async function voidBillAction(billId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => voidBill(db, companyId, billId, { date: text(form, "date") }));
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function updatePurchaseSettingsAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) =>
      updatePurchaseSettings(db, companyId, {
        payableAccountId: Number(form.get("payableAccountId")) || null,
        defaultPaymentAccountId: Number(form.get("defaultPaymentAccountId")) || null,
      }),
    );
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Supplier payments
// ---------------------------------------------------------------------------

export async function recordSupplierPaymentAction(_: ActionState, form: FormData): Promise<ActionState> {
  let paymentId: number;
  try {
    const input = JSON.parse(text(form, "payload") || "{}") as SupplierPaymentInput;
    paymentId = (await asMember(({ db, companyId }) => recordSupplierPayment(db, companyId, input))).id;
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  afterSave(form, `/supplier-payments/${paymentId}`);
}

export async function voidSupplierPaymentAction(paymentId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => voidSupplierPayment(db, companyId, paymentId, { date: text(form, "date") }));
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  return { ok: true };
}
