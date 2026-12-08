"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { IMPORT_LABELS, importRecords, isImportKind, type ImportKind, type RecordImportResult } from "@/lib/imports";
import { asMember } from "./member";
import { toState, type ActionState } from "./state";

// CSV imports of customers, suppliers, products & services and the chart of accounts. Every action
// re-checks the session and membership through asMember.

/** Reads the file on the server and says what importing it would do. Changes nothing. */
export async function checkRecordImportAction(
  kind: ImportKind,
  input: { text: string; mapping: unknown },
): Promise<{ error: string } | { check: RecordImportResult }> {
  try {
    if (!isImportKind(kind)) return { error: "This list can't be imported." };
    const check = await asMember(({ db, companyId }) => importRecords(db, companyId, kind, input, { dryRun: true }));
    return { check: { ...check, errors: check.errors.slice(0, 50), notes: check.notes.slice(0, 50) } };
  } catch (err) {
    return { error: toState(err)?.error ?? "The file could not be read." };
  }
}

export async function importRecordsAction(kind: ImportKind, _: ActionState, form: FormData): Promise<ActionState> {
  let result: RecordImportResult;
  try {
    if (!isImportKind(kind)) return { error: "This list can't be imported." };
    const mapping: unknown = JSON.parse(String(form.get("mapping") ?? "") || "null");
    result = await asMember(({ db, companyId }) =>
      importRecords(db, companyId, kind, {
        fileName: String(form.get("fileName") ?? ""),
        text: String(form.get("text") ?? ""),
        mapping,
      }),
    );
  } catch (err) {
    if (err instanceof SyntaxError) return { error: "The form could not be read. Please try again." };
    return toState(err);
  }
  revalidatePath("/", "layout");
  redirect(`${IMPORT_LABELS[kind].href}?imported=${result.imported}&skipped=${result.skipped}`);
}
