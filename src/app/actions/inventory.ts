"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createItem, updateItem, type ItemInput } from "@/lib/catalog/items";
import {
  createLocation,
  createReceipt,
  createSupplier,
  deleteReceiptDraft,
  disableInventory,
  enableInventory,
  postAdjustment,
  postReceipt,
  postStockCount,
  postTransfer,
  updateInventorySettings,
  updateLocation,
  updateReceiptDraft,
  updateSupplier,
  voidReceipt,
  type AdjustmentInput,
  type ReceiptInput,
  type StockCountInput,
  type SupplierInput,
  type TransferInput,
} from "@/lib/inventory";
import { AuthError } from "@/lib/auth/errors";
import { asMember } from "./member";
import { toState, type ActionState } from "./state";

// Every action re-checks the session and membership through asMember; the
// services re-check that the inventory feature is on.

function revalidateBooks() {
  revalidatePath("/", "layout");
}

const text = (form: FormData, key: string) => String(form.get(key) ?? "");
const id = (form: FormData, key: string) => Number(form.get(key)) || null;

function payload<T>(form: FormData): T {
  return JSON.parse(text(form, "payload") || "{}") as T;
}

function fail(err: unknown): ActionState {
  if (err instanceof SyntaxError) return { error: "The form could not be read. Please try again." };
  return toState(err);
}

// ---------------------------------------------------------------------------
// Features (owners only)
// ---------------------------------------------------------------------------

export async function enableInventoryAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(async ({ db, companyId, role }) => {
      if (role !== "owner") throw new AuthError("FORBIDDEN", "Only owners can change features.");
      await enableInventory(db, companyId, {
        inventoryAccountId: id(form, "inventoryAccountId"),
        cogsAccountId: id(form, "cogsAccountId"),
        adjustmentAccountId: id(form, "adjustmentAccountId"),
        payableAccountId: id(form, "payableAccountId"),
      });
    });
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  redirect("/inventory");
}

export async function disableInventoryAction(_: ActionState): Promise<ActionState> {
  try {
    await asMember(async ({ db, companyId, role }) => {
      if (role !== "owner") throw new AuthError("FORBIDDEN", "Only owners can change features.");
      await disableInventory(db, companyId);
    });
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function updateInventorySettingsAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) =>
      updateInventorySettings(db, companyId, {
        inventoryAccountId: id(form, "inventoryAccountId"),
        cogsAccountId: id(form, "cogsAccountId"),
        adjustmentAccountId: id(form, "adjustmentAccountId"),
        payableAccountId: id(form, "payableAccountId"),
      }),
    );
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Catalog items (every company)
// ---------------------------------------------------------------------------

function itemFromForm(form: FormData): ItemInput {
  return {
    sku: text(form, "sku"),
    name: text(form, "name"),
    description: text(form, "description"),
    unit: text(form, "unit"),
    salePrice: text(form, "salePrice"),
    taxRate: text(form, "taxRate"),
    revenueAccountId: id(form, "revenueAccountId"),
    trackStock: form.get("trackStock") === "on",
    reorderLevel: text(form, "reorderLevel"),
  };
}

function itemValues(input: ItemInput): Record<string, string> {
  return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, v === true ? "on" : String(v ?? "")]));
}

export async function createItemAction(_: ActionState, form: FormData): Promise<ActionState> {
  const input = itemFromForm(form);
  let itemId: number;
  try {
    itemId = (await asMember(({ db, companyId }) => createItem(db, companyId, input))).id;
  } catch (err) {
    return { ...fail(err), values: itemValues(input) };
  }
  revalidateBooks();
  redirect(`/items/${itemId}`);
}

export async function updateItemAction(itemId: number, _: ActionState, form: FormData): Promise<ActionState> {
  const input = itemFromForm(form);
  try {
    await asMember(({ db, companyId }) =>
      updateItem(db, companyId, itemId, { ...input, isActive: form.get("isActive") === "on" }),
    );
  } catch (err) {
    return { ...fail(err), values: itemValues(input) };
  }
  revalidateBooks();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Suppliers and locations
// ---------------------------------------------------------------------------

function supplierFromForm(form: FormData): SupplierInput {
  return {
    name: text(form, "name"),
    email: text(form, "email"),
    phone: text(form, "phone"),
    address: text(form, "address"),
    taxId: text(form, "taxId"),
  };
}

export async function createSupplierAction(_: ActionState, form: FormData): Promise<ActionState> {
  const input = supplierFromForm(form);
  let supplierId: number;
  try {
    supplierId = (await asMember(({ db, companyId }) => createSupplier(db, companyId, input))).id;
  } catch (err) {
    return { ...fail(err), values: input as Record<string, string> };
  }
  revalidateBooks();
  redirect(text(form, "returnTo") === "receipt" ? `/inventory/receipts/new?supplier=${supplierId}` : "/suppliers");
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
  redirect("/suppliers");
}

export async function createLocationAction(_: ActionState, form: FormData): Promise<ActionState> {
  const values = { code: text(form, "code"), name: text(form, "name") };
  try {
    await asMember(({ db, companyId }) => createLocation(db, companyId, values));
  } catch (err) {
    return { ...fail(err), values };
  }
  revalidateBooks();
  return { ok: true };
}

export async function updateLocationAction(locationId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) =>
      updateLocation(db, companyId, locationId, {
        name: text(form, "name"),
        isActive: form.get("isActive") === "on",
      }),
    );
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Stock documents
// ---------------------------------------------------------------------------

/** Create or update a receipt draft; intent=post posts it as well. */
export async function saveReceiptAction(receiptId: number | null, _: ActionState, form: FormData): Promise<ActionState> {
  const post = form.get("intent") === "post";
  let savedId: number;
  try {
    const input = payload<ReceiptInput>(form);
    const saved = await asMember(({ db, companyId }) =>
      receiptId ? updateReceiptDraft(db, companyId, receiptId, input, { post }) : createReceipt(db, companyId, input, { post }),
    );
    savedId = saved.id;
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  redirect(`/inventory/receipts/${savedId}`);
}

export async function postReceiptAction(receiptId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => postReceipt(db, companyId, receiptId));
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function deleteReceiptDraftAction(receiptId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => deleteReceiptDraft(db, companyId, receiptId));
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  redirect("/inventory/receipts");
}

export async function voidReceiptAction(receiptId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => voidReceipt(db, companyId, receiptId, { date: text(form, "date") }));
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function postAdjustmentAction(_: ActionState, form: FormData): Promise<ActionState> {
  let adjustmentId: number;
  try {
    const input = payload<AdjustmentInput>(form);
    adjustmentId = (await asMember(({ db, companyId }) => postAdjustment(db, companyId, input))).id;
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  redirect(`/inventory/adjustments/${adjustmentId}`);
}

export async function postStockCountAction(_: ActionState, form: FormData): Promise<ActionState> {
  let adjustmentId: number;
  try {
    const input = payload<StockCountInput>(form);
    adjustmentId = (await asMember(({ db, companyId }) => postStockCount(db, companyId, input))).id;
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  redirect(`/inventory/adjustments/${adjustmentId}`);
}

export async function postTransferAction(_: ActionState, form: FormData): Promise<ActionState> {
  let transferId: number;
  try {
    const input = payload<TransferInput>(form);
    transferId = (await asMember(({ db, companyId }) => postTransfer(db, companyId, input))).id;
  } catch (err) {
    return fail(err);
  }
  revalidateBooks();
  redirect(`/inventory/transfers/${transferId}`);
}
