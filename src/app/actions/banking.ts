"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  acceptSuggestions,
  completeReconciliation,
  createBankAccount,
  deleteBankAccount,
  discardReconciliation,
  getBankAccount,
  importStatement,
  matchLine,
  postBankItem,
  previewImport,
  recordBankMoney,
  removeImport,
  reopenReconciliation,
  setCleared,
  setIgnored,
  startReconciliation,
  tickBulk,
  unmatchLine,
  updateBankAccount,
  updateReconciliation,
  type BankAccountInput,
  type BankDirection,
  type BankMoneyInput,
  type BulkTick,
  type ImportPreview,
} from "@/lib/banking";
import { BANKING_ENABLED, BANKING_OFF_MESSAGE } from "@/lib/banking/enabled";
import { LedgerError } from "@/lib/ledger/errors";
import { asMember as asAnyMember } from "./member";
import { toState, type ActionState } from "./state";

// Banking: bank accounts, statement imports, matching and reconciliation.
// Every action re-checks the session and membership through asMember, and is
// refused while banking is switched off (src/lib/banking/enabled.ts).

const asMember: typeof asAnyMember = async (fn, permission) => {
  if (!BANKING_ENABLED) throw new LedgerError("FEATURE_DISABLED", BANKING_OFF_MESSAGE);
  return asAnyMember(fn, permission);
};

function revalidateBooks() {
  revalidatePath("/", "layout");
}

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

function accountFields(form: FormData): Omit<BankAccountInput, "accountId"> {
  return {
    kind: text(form, "kind") as BankAccountInput["kind"],
    bankName: text(form, "bankName"),
    numberTail: text(form, "numberTail"),
  };
}

// ---------------------------------------------------------------------------
// Bank accounts
// ---------------------------------------------------------------------------

export async function createBankAccountAction(_: ActionState, form: FormData): Promise<ActionState> {
  let id: number;
  try {
    const input = {
      ...accountFields(form),
      accountId: Number(form.get("accountId")) || 0,
      // Only offered to companies with a foreign currency; blank = the base currency.
      currency: String(form.get("currency") ?? "").trim() || null,
    };
    id = (await asMember(({ db, companyId }) => createBankAccount(db, companyId, input))).id;
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  redirect(`/banking/${id}`);
}

export async function updateBankAccountAction(bankAccountId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => updateBankAccount(db, companyId, bankAccountId, accountFields(form)));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  redirect(`/banking/${bankAccountId}`);
}

export async function setBankAccountActiveAction(bankAccountId: number, isActive: boolean, _: ActionState): Promise<ActionState> {
  try {
    await asMember(async ({ db, companyId }) => {
      const current = await getBankAccount(db, companyId, bankAccountId);
      await updateBankAccount(db, companyId, bankAccountId, {
        kind: current.kind,
        bankName: current.bankName,
        numberTail: current.numberTail,
        isActive,
      });
    });
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function deleteBankAccountAction(bankAccountId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => deleteBankAccount(db, companyId, bankAccountId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  redirect("/banking");
}

// ---------------------------------------------------------------------------
// Statement import
// ---------------------------------------------------------------------------

/** Reads the file on the server and says what importing it would do. Changes nothing. */
export async function previewImportAction(
  bankAccountId: number,
  input: { text: string; mapping: unknown },
): Promise<{ error: string } | { preview: ImportPreview }> {
  try {
    const preview = await asMember(({ db, companyId }) => previewImport(db, companyId, bankAccountId, input));
    // The page shows a sample; the counts cover the whole file.
    return { preview: { ...preview, rows: preview.rows.slice(0, 200), errors: preview.errors.slice(0, 50) } };
  } catch (err) {
    return { error: toState(err)?.error ?? "The file could not be read." };
  }
}

export async function importStatementAction(bankAccountId: number, _: ActionState, form: FormData): Promise<ActionState> {
  let result: { imported: number; skipped: number };
  try {
    const mapping: unknown = JSON.parse(text(form, "mapping") || "null");
    result = await asMember(({ db, companyId }) =>
      importStatement(db, companyId, bankAccountId, { fileName: text(form, "fileName"), text: text(form, "text"), mapping }),
    );
  } catch (err) {
    if (err instanceof SyntaxError) return { error: "The form could not be read. Please try again." };
    return toState(err);
  }
  revalidateBooks();
  redirect(`/banking/${bankAccountId}?imported=${result.imported}&skipped=${result.skipped}`);
}

export async function removeImportAction(importId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => removeImport(db, companyId, importId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** Matches a statement row to a ledger line: the bound one (a suggestion), or the one picked in the form. */
export async function matchLineAction(
  statementLineId: number,
  journalLineId: number | null,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const lineId = journalLineId ?? Number(form.get("lineId"));
    if (!Number.isSafeInteger(lineId) || lineId <= 0) return { error: "Choose the entry this row belongs to." };
    await asMember(({ db, companyId }) => matchLine(db, companyId, statementLineId, lineId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function unmatchLineAction(statementLineId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => unmatchLine(db, companyId, statementLineId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function setIgnoredAction(statementLineId: number, ignored: boolean, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => setIgnored(db, companyId, statementLineId, ignored));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function acceptSuggestionsAction(bankAccountId: number, _: ActionState): Promise<ActionState> {
  let n: number;
  try {
    n = await asMember(({ db, companyId }) => acceptSuggestions(db, companyId, bankAccountId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true, values: { message: n === 0 ? "No clear matches were found." : `Matched ${n} row${n === 1 ? "" : "s"}.` } };
}

/** Posts a simple entry for a statement row (fee, interest, transfer...) and matches it. */
export async function quickEntryAction(statementLineId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    const input = { accountId: Number(form.get("accountId")) || 0, description: text(form, "description") };
    await asMember(({ db, companyId }) => postBankItem(db, companyId, statementLineId, input));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

/** Spend or receive money on a bank account with no statement row: one posted journal entry. */
export async function recordBankMoneyAction(
  bankAccountId: number,
  direction: BankDirection,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  let entryId: number;
  try {
    const input = JSON.parse(text(form, "payload") || "{}") as Omit<BankMoneyInput, "direction">;
    entryId = (await asMember(({ db, companyId }) => recordBankMoney(db, companyId, bankAccountId, { ...input, direction }))).id;
  } catch (err) {
    if (err instanceof SyntaxError) return { error: "The form could not be read. Please try again." };
    return toState(err);
  }
  revalidateBooks();
  redirect(`/journal/${entryId}`);
}

// ---------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------

export async function startReconciliationAction(bankAccountId: number, _: ActionState, form: FormData): Promise<ActionState> {
  let id: number;
  try {
    const input = {
      statementDate: text(form, "statementDate"),
      closingBalance: text(form, "closingBalance"),
      notes: text(form, "notes"),
    };
    id = (await asMember(({ db, companyId }) => startReconciliation(db, companyId, bankAccountId, input))).id;
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  redirect(`/banking/${bankAccountId}/reconcile/${id}`);
}

export async function updateReconciliationAction(reconciliationId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    const input = { closingBalance: text(form, "closingBalance"), notes: text(form, "notes") };
    await asMember(({ db, companyId }) => updateReconciliation(db, companyId, reconciliationId, input));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

/** Ticks or unticks lines. Called straight from the tick list, so it returns the error instead of form state. */
export async function setClearedAction(
  reconciliationId: number,
  lineIds: number[],
  cleared: boolean,
): Promise<{ error?: string }> {
  try {
    const ids = Array.isArray(lineIds) ? lineIds.slice(0, 5000).map(Number) : [];
    await asMember(({ db, companyId }) => setCleared(db, companyId, reconciliationId, { lineIds: ids, cleared: Boolean(cleared) }));
  } catch (err) {
    return { error: toState(err)?.error ?? "The change could not be saved." };
  }
  revalidateBooks();
  return {};
}

export async function tickBulkAction(reconciliationId: number, which: BulkTick, _: ActionState): Promise<ActionState> {
  let n: number;
  try {
    if (!["matched", "cancelled", "all", "none"].includes(which)) return { error: "Unknown selection." };
    n = await asMember(({ db, companyId }) => tickBulk(db, companyId, reconciliationId, which));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  const lines = `${n} line${n === 1 ? "" : "s"}`;
  return { ok: true, values: { message: which === "none" ? `Unticked ${lines}.` : n === 0 ? "Nothing more to tick." : `Ticked ${lines}.` } };
}

export async function completeReconciliationAction(reconciliationId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => completeReconciliation(db, companyId, reconciliationId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

/** Reopening unlocks a finished reconciliation, so it is for owners and accountants only. */
export async function reopenReconciliationAction(reconciliationId: number, _: ActionState): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => reopenReconciliation(db, companyId, reconciliationId), "reconciliation.reopen");
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  return { ok: true };
}

export async function discardReconciliationAction(
  bankAccountId: number,
  reconciliationId: number,
  _: ActionState,
): Promise<ActionState> {
  try {
    await asMember(({ db, companyId }) => discardReconciliation(db, companyId, reconciliationId));
  } catch (err) {
    return toState(err);
  }
  revalidateBooks();
  redirect(`/banking/${bankAccountId}`);
}
