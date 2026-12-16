"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  createAsset,
  createAssetClass,
  deleteAsset,
  disposeAsset,
  postDepreciationRun,
  restoreAsset,
  updateAsset,
  updateAssetClass,
  voidDepreciationRun,
  type AssetInput,
} from "@/lib/assets";
import { afterSave } from "@/lib/after-save";
import { asMember } from "./member";
import { toState, type ActionState } from "./state";

// Fixed assets: classes, the register and depreciation runs. Every action
// re-checks the session and membership through asMember. A class decides
// which accounts depreciation posts to, so it is for owners and accountants
// (`accounting.settings`); the register and the runs are day-to-day
// bookkeeping.

function revalidateBooks() {
  revalidatePath("/", "layout");
}

const text = (form: FormData, key: string) => String(form.get(key) ?? "");
const id = (form: FormData, key: string) => Number(form.get(key)) || 0;

/** Adds an asset class (classId null) or changes one. */
export async function saveAssetClassAction(classId: number | null, _: ActionState, form: FormData): Promise<ActionState> {
  const values = {
    name: text(form, "name"),
    rate: text(form, "rate"),
    assetAccountId: text(form, "assetAccountId"),
    accumulatedAccountId: text(form, "accumulatedAccountId"),
    expenseAccountId: text(form, "expenseAccountId"),
  };
  const isActive = form.get("isActive") === "on";
  const input = {
    name: values.name,
    rate: values.rate,
    assetAccountId: id(form, "assetAccountId"),
    accumulatedAccountId: id(form, "accumulatedAccountId"),
    expenseAccountId: id(form, "expenseAccountId"),
  };
  try {
    await asMember(async ({ db, companyId }) => {
      if (classId) await updateAssetClass(db, companyId, classId, { ...input, isActive });
      else await createAssetClass(db, companyId, input);
    }, "accounting.settings");
  } catch (err) {
    return { ...toState(err), values: { ...values, isActive: isActive ? "on" : "" } };
  }
  revalidateBooks();
  if (classId) redirect("/assets/classes");
  return { ok: true };
}

function assetFromForm(form: FormData): AssetInput {
  return {
    classId: id(form, "classId"),
    name: text(form, "name"),
    reference: text(form, "reference"),
    acquiredDate: text(form, "acquiredDate"),
    cost: text(form, "cost"),
    depreciationStartDate: text(form, "depreciationStartDate"),
    openingAccumulated: text(form, "openingAccumulated"),
    notes: text(form, "notes"),
  };
}

const assetValues = (input: AssetInput): Record<string, string> =>
  Object.fromEntries(Object.entries(input).map(([k, v]) => [k, String(v ?? "")]));

/** Adds an asset (assetId null) or changes one. */
export async function saveAssetAction(assetId: number | null, _: ActionState, form: FormData): Promise<ActionState> {
  const input = assetFromForm(form);
  let savedId: number;
  try {
    savedId = (
      await asMember(({ db, companyId }) =>
        assetId ? updateAsset(db, companyId, assetId, input) : createAsset(db, companyId, input),
      )
    ).id;
  } catch (err) {
    return { ...toState(err), values: assetValues(input) };
  }
  revalidateBooks();
  // From the pop-up over the register, a new asset lands back on the list.
  afterSave(form, `/assets/${savedId}`, "/assets");
}

export async function disposeAssetAction(assetId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => disposeAsset(db, companyId, assetId, { date: text(form, "date") }));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function restoreAssetAction(assetId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => restoreAsset(db, companyId, assetId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function deleteAssetAction(assetId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => deleteAsset(db, companyId, assetId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  redirect("/assets");
}

export async function postDepreciationRunAction(_: ActionState, form: FormData): Promise<ActionState> {
  let runId: number;
  try {
    runId = (
      await asMember(({ db, companyId }) =>
        postDepreciationRun(db, companyId, { date: text(form, "date"), notes: text(form, "notes") }),
      )
    ).id;
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  redirect(`/assets/depreciation/${runId}`);
}

export async function voidDepreciationRunAction(runId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => voidDepreciationRun(db, companyId, runId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}
