"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { ACCOUNT_TYPES } from "@/db/schema";
import { getDb } from "@/db";
import {
  closePeriod,
  createAccount,
  createEntry,
  createFiscalYear,
  deleteDraft,
  getDefaultCompany,
  LedgerError,
  postEntry,
  reopenPeriod,
  reverseEntry,
  updateAccount,
  updateDraft,
  type EntryInput,
} from "@/lib/ledger";
import { setUpCompany } from "@/lib/ledger/setup";

// No authentication yet: every action works on the single default company.
// When users arrive, check the session and permissions at the top of each action.

export type ActionState = {
  error?: string;
  lineErrors?: Record<number, string>;
  ok?: boolean;
} | null;

async function company() {
  const db = getDb();
  const c = await getDefaultCompany(db);
  if (!c) throw new Error("No company set up yet.");
  return { db, companyId: c.id };
}

/** Turns expected business-rule failures into form state; rethrows the rest. */
function toState(err: unknown): ActionState {
  if (err instanceof LedgerError) {
    return {
      error: err.message,
      lineErrors: (err.details?.lineErrors as Record<number, string> | undefined) ?? undefined,
    };
  }
  if (err instanceof z.ZodError) return { error: err.issues[0]?.message ?? "Invalid input." };
  throw err;
}

function revalidateLedger() {
  revalidatePath("/", "layout");
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

export async function setUpCompanyAction(_: ActionState, form: FormData): Promise<ActionState> {
  const db = getDb();
  if (await getDefaultCompany(db)) redirect("/");
  try {
    const year = Number(form.get("year"));
    if (!Number.isInteger(year)) return { error: "Enter a valid starting year." };
    await setUpCompany(db, {
      name: String(form.get("name") ?? ""),
      baseCurrency: String(form.get("currency") ?? "USD"),
      years: [year, year + 1],
    });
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
  const { db, companyId } = await company();
  const post = form.get("intent") === "post";
  let id: number;
  try {
    const input = JSON.parse(String(form.get("payload") ?? "{}")) as EntryInput;
    const saved = entryId
      ? await updateDraft(db, companyId, entryId, input, { post })
      : await createEntry(db, companyId, input, { post });
    id = saved.id;
  } catch (err) {
    if (err instanceof SyntaxError) return { error: "The form could not be read. Please try again." };
    return toState(err);
  }
  revalidateLedger();
  redirect(`/journal/${id}`);
}

export async function postEntryAction(entryId: number, _: ActionState): Promise<ActionState> {
  const { db, companyId } = await company();
  try {
    await postEntry(db, companyId, entryId);
  } catch (err) {
    return toState(err);
  }
  revalidateLedger();
  return { ok: true };
}

export async function deleteDraftAction(entryId: number, _: ActionState): Promise<ActionState> {
  const { db, companyId } = await company();
  try {
    await deleteDraft(db, companyId, entryId);
  } catch (err) {
    return toState(err);
  }
  revalidateLedger();
  redirect("/journal");
}

export async function reverseEntryAction(entryId: number, _: ActionState, form: FormData): Promise<ActionState> {
  const { db, companyId } = await company();
  let reversalId: number;
  try {
    const r = await reverseEntry(db, companyId, entryId, { date: String(form.get("date") ?? "") });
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
  const { db, companyId } = await company();
  try {
    const f = accountForm.parse(Object.fromEntries(form));
    await createAccount(db, companyId, {
      code: f.code,
      name: f.name,
      type: f.type,
      parentId: f.parentId ? Number(f.parentId) : null,
      isPostable: f.isHeader !== "on",
      description: f.description || null,
    });
  } catch (err) {
    return toState(err);
  }
  revalidateLedger();
  redirect("/accounts");
}

export async function updateAccountAction(accountId: number, _: ActionState, form: FormData): Promise<ActionState> {
  const { db, companyId } = await company();
  try {
    await updateAccount(db, companyId, accountId, {
      name: String(form.get("name") ?? ""),
      description: String(form.get("description") ?? "") || null,
    });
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
  const { db, companyId } = await company();
  try {
    await updateAccount(db, companyId, accountId, { isActive });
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
  const { db, companyId } = await company();
  try {
    if (status === "closed") await closePeriod(db, companyId, periodId);
    else await reopenPeriod(db, companyId, periodId);
  } catch (err) {
    return toState(err);
  }
  revalidateLedger();
  return { ok: true };
}

export async function createFiscalYearAction(_: ActionState, form: FormData): Promise<ActionState> {
  const { db, companyId } = await company();
  try {
    await createFiscalYear(db, companyId, Number(form.get("year")));
  } catch (err) {
    return toState(err);
  }
  revalidateLedger();
  return { ok: true };
}
