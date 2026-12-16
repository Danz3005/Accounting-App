"use server";

import { afterSave } from "@/lib/after-save";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { ACCOUNT_TYPES, type CashFlowCategory } from "@/db/schema";
import { getDb } from "@/db";
import {
  closePeriod,
  createAccount,
  createEntry,
  createFiscalYear,
  deleteDraft,
  postEntry,
  reopenPeriod,
  reverseEntry,
  updateAccount,
  updateDraft,
  type EntryInput,
} from "@/lib/ledger";
import { runAs } from "@/lib/ledger/audit";
import { setUpCompany } from "@/lib/ledger/setup";
import { getMembership } from "@/lib/auth/members";
import { INVENTORY_ENABLED } from "@/lib/inventory/enabled";
import { requireUser } from "@/lib/auth/session";
import { asMember } from "./member";
import { toState, type ActionState } from "./state";

function revalidateLedger() {
  revalidatePath("/", "layout");
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

/** Creates a company owned by the signed-in user. Only for users without one. */
export async function setUpCompanyAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireUser({ renew: true });
    const db = getDb();
    if (await getMembership(db, user.id)) redirect("/");
    const year = Number(form.get("year"));
    if (!Number.isInteger(year)) return { error: "Enter a valid starting year." };
    await runAs({ userId: user.id, email: user.email }, () =>
      setUpCompany(db, {
        name: String(form.get("name") ?? ""),
        baseCurrency: String(form.get("currency") ?? "USD"),
        years: [year, year + 1],
        ownerUserId: user.id,
        // The tick is not offered while the module is switched off (src/lib/inventory/enabled.ts).
        inventory: INVENTORY_ENABLED && form.get("inventory") === "on",
      }),
    );
  } catch (err) {
    return toState(err);
  }
  revalidateLedger();
  redirect("/");
}

// ---------------------------------------------------------------------------
// Journal entries
// ---------------------------------------------------------------------------

/** Create or update an entry. The submit button decides: intent=draft or intent=post. */
export async function saveEntryAction(
  entryId: number | null,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const post = form.get("intent") === "post";
  let id: number;
  try {
    const input = JSON.parse(String(form.get("payload") ?? "{}")) as EntryInput;
    const saved = await asMember(({ db, companyId }) =>
      entryId
        ? updateDraft(db, companyId, entryId, input, { post })
        : createEntry(db, companyId, input, { post }),
    );
    id = saved.id;
  } catch (err) {
    if (err instanceof SyntaxError) return { error: "The form could not be read. Please try again." };
    return toState(err);
  }
  revalidateLedger();
  afterSave(form, `/journal/${id}`, post ? `/journal/${id}` : "/journal");
}

export async function postEntryAction(entryId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => postEntry(db, companyId, entryId));
  } catch (err) {
    return toState(err);
  }
  revalidateLedger();
  return { ok: true };
}

export async function deleteDraftAction(entryId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => deleteDraft(db, companyId, entryId));
  } catch (err) {
    return toState(err);
  }
  revalidateLedger();
  redirect("/journal");
}

export async function reverseEntryAction(entryId: number, _: ActionState, form: FormData): Promise<ActionState> {
  let reversalId: number;
  try {
    const r = await asMember(({ db, companyId }) =>
      reverseEntry(db, companyId, entryId, { date: String(form.get("date") ?? "") }),
    );
    reversalId = r.id;
  } catch (err) {
    return toState(err);
  }
  revalidateLedger();
  redirect(`/journal/${reversalId}`);
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

const accountForm = z.object({
  code: z.string(),
  name: z.string(),
  type: z.enum(ACCOUNT_TYPES, { message: "Choose an account type" }),
  parentId: z.string().optional(),
  isHeader: z.string().optional(),
  description: z.string().optional(),
});

export async function createAccountAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const f = accountForm.parse(Object.fromEntries(form));
    await asMember(({ db, companyId }) =>
      createAccount(db, companyId, {
        code: f.code,
        name: f.name,
        type: f.type,
        parentId: f.parentId ? Number(f.parentId) : null,
        isPostable: f.isHeader !== "on",
        description: f.description || null,
      }),
    );
  } catch (err) {
    return toState(err);
  }
  revalidateLedger();
  afterSave(form, "/accounts");
}

export async function updateAccountAction(accountId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) =>
      updateAccount(db, companyId, accountId, {
        name: String(form.get("name") ?? ""),
        description: String(form.get("description") ?? "") || null,
        // Only sent for balance sheet accounts; the service validates the value.
        ...(form.has("cashFlowCategory")
          ? { cashFlowCategory: String(form.get("cashFlowCategory")) as CashFlowCategory }
          : {}),
        // Only offered for accounts that can be cash (the form sends the marker with the tick).
        ...(form.has("cashOffered") ? { isCash: form.get("isCash") === "on" } : {}),
      }),
    );
  } catch (err) {
    return toState(err);
  }
  revalidateLedger();
  return { ok: true };
}

export async function setAccountActiveAction(
  accountId: number,
  isActive: boolean,
  _: ActionState,
): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => updateAccount(db, companyId, accountId, { isActive }));
  } catch (err) {
    return toState(err);
  }
  revalidateLedger();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Fiscal periods
// ---------------------------------------------------------------------------

export async function setPeriodStatusAction(
  periodId: number,
  status: "open" | "closed",
  _: ActionState,
): Promise<ActionState> {
  try {
    // Closing locks a period for everyone; reopening unlocks it. Owners and accountants only.
    await asMember(
      ({ db, companyId }) => (status === "closed" ? closePeriod(db, companyId, periodId) : reopenPeriod(db, companyId, periodId)),
      "periods.manage",
    );
  } catch (err) {
    return toState(err);
  }
  revalidateLedger();
  return { ok: true };
}

export async function createFiscalYearAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    // The form sets beforeBooks only after asking (see add-year-form.tsx).
    const beforeBooks = form.get("beforeBooks") === "1";
    await asMember(
      ({ db, companyId }) => createFiscalYear(db, companyId, Number(form.get("year")), { beforeBooks }),
      "periods.manage",
    );
  } catch (err) {
    return toState(err);
  }
  revalidateLedger();
  return { ok: true };
}
