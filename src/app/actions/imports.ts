"use server";

import { revalidatePath } from "next/cache";
import { afterSave } from "@/lib/after-save";
import { importedHref, importRecords, isImportKind, type ImportKind, type RecordImportResult } from "@/lib/imports";
import { CATALOG_ENABLED, CATALOG_OFF_MESSAGE } from "@/lib/catalog/enabled";
import { LedgerError } from "@/lib/ledger/errors";
import { asMember } from "./member";
import { toState, type ActionState } from "./state";

// CSV imports of lists (customers, suppliers, products & services, the chart of accounts) and of
// documents (draft invoices, bills and journal entries; opening documents). Every action re-checks
// the session and membership through asMember. While the product & service catalog is switched off
// (src/lib/catalog/enabled.ts) the item list can't be imported and an invoice file names no items.

/** The mapping as sent, without the item column of an invoice file while the catalog is off. */
function allowedMapping(kind: ImportKind, mapping: unknown): unknown {
  if (CATALOG_ENABLED || kind !== "invoices" || !mapping || typeof mapping !== "object") return mapping;
  const columns = (mapping as { columns?: unknown }).columns;
  if (!columns || typeof columns !== "object") return mapping;
  return { ...mapping, columns: { ...columns, item: null } };
}

function refuseCatalog(kind: ImportKind) {
  if (!CATALOG_ENABLED && kind === "items") throw new LedgerError("FEATURE_DISABLED", CATALOG_OFF_MESSAGE);
}

/** Reads the file on the server and says what importing it would do. Changes nothing. */
export async function checkRecordImportAction(
  kind: ImportKind,
  input: { text: string; mapping: unknown; openingDate?: string },
): Promise<{ error: string } | { check: RecordImportResult }> {
  try {
    if (!isImportKind(kind)) return { error: "This list can't be imported." };
    refuseCatalog(kind);
    const checked = { ...input, mapping: allowedMapping(kind, input.mapping) };
    const check = await asMember(({ db, companyId }) => importRecords(db, companyId, kind, checked, { dryRun: true }));
    return { check: { ...check, errors: check.errors.slice(0, 50), notes: check.notes.slice(0, 50) } };
  } catch (err) {
    return { error: toState(err)?.error ?? "The file could not be read." };
  }
}

export async function importRecordsAction(kind: ImportKind, _: ActionState, form: FormData): Promise<ActionState> {
  let result: RecordImportResult;
  try {
    if (!isImportKind(kind)) return { error: "This list can't be imported." };
    refuseCatalog(kind);
    const mapping = allowedMapping(kind, JSON.parse(String(form.get("mapping") ?? "") || "null"));
    result = await asMember(({ db, companyId }) =>
      importRecords(db, companyId, kind, {
        fileName: String(form.get("fileName") ?? ""),
        text: String(form.get("text") ?? ""),
        mapping,
        openingDate: String(form.get("openingDate") ?? ""),
      }),
    );
  } catch (err) {
    if (err instanceof SyntaxError) return { error: "The form could not be read. Please try again." };
    return toState(err);
  }
  revalidatePath("/", "layout");
  // From a pop-up (from=modal) the list replaces it in history, so Back does not reopen an empty import.
  afterSave(form, importedHref(kind, result));
}
