"use client";

import { useActionState, useMemo, useState, useTransition } from "react";
import { checkRecordImportAction, importRecordsAction } from "@/app/actions/imports";
import { CATALOG_ENABLED } from "@/lib/catalog/enabled";
import { DATE_FORMAT_LABELS, DATE_FORMATS, decodeTextFile, type DateFormat } from "@/lib/imports/values";
import { parseCsv, toCsv } from "@/lib/csv";
import {
  groupImportRows,
  guessImportMapping,
  IMPORT_LABELS,
  importFields,
  isDocumentKind,
  isLineKind,
  isOpeningKind,
  mapImportRows,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ROWS,
  type ImportKind,
  type ImportMapping,
} from "@/lib/imports/fields";
import { FormError, submitWithoutReset } from "./action-form";
import { ModalCancel, ModalFromField } from "./route-modal";
import { BoxTitle, btn, Card, input, label, td, th } from "./ui";

type Check = {
  imported: number;
  skipped: number;
  errors: Array<{ row: number; message: string }>;
  notes: Array<{ row: number; message: string }>;
};

/** How each import tells that a record is already there. */
const SAME: Record<ImportKind, string> = {
  customers: "name",
  suppliers: "name",
  items: "SKU or name",
  accounts: "code",
  invoices: "customer and invoice number",
  bills: "supplier and supplier invoice number",
  journal: "entry number and date",
  "opening-customers": "customer and number",
  "opening-suppliers": "supplier and number",
};

/** What importing does, under the form. */
function WhatItDoes({ kind }: { kind: ImportKind }) {
  const names = IMPORT_LABELS[kind];
  const skipped = `${/^[aeiou]/.test(names.one) ? "An" : "A"} ${names.one} that is already there (same ${SAME[kind]}) is skipped, never changed, so importing a file twice adds nothing twice.`;
  if (names.draft) {
    return (
      <>
        Each {names.one} is saved as a draft, as if you had typed it in. Nothing is posted until you open the draft and{" "}
        {kind === "invoices" ? "issue" : "post"} it. {skipped}
      </>
    );
  }
  if (isOpeningKind(kind)) {
    return (
      <>
        Each row is posted at once against the opening balance account, with no tax, as if you had typed it in. A
        negative amount becomes unused credit. {skipped} A mistake found later is fixed by voiding that document.
      </>
    );
  }
  return (
    <>
      Each row becomes a new {names.one}, as if you had typed it in. {skipped}
    </>
  );
}

/**
 * Choose a CSV file of a list (customers, suppliers, items, accounts) or of documents (invoices, bills,
 * journal entries, opening documents), say which column is which, check it, import.
 */
export function RecordImportForm({
  kind,
  has,
  openingDate: proposedDate,
}: {
  kind: ImportKind;
  has: { multiCurrency: boolean; inventory: boolean };
  /** The two opening imports: the date to propose for everything in the file. */
  openingDate?: string;
}) {
  const [state, action, pending] = useActionState(importRecordsAction.bind(null, kind), null);
  const [openingDate, setOpeningDate] = useState(proposedDate ?? "");
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [mapping, setMapping] = useState<ImportMapping | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [checking, startCheck] = useTransition();

  const names = IMPORT_LABELS[kind];
  // An invoice file names no items while the product & service catalog is switched off (the server drops the column too).
  const fields = useMemo(
    () => importFields(kind, has).filter((f) => CATALOG_ENABLED || kind !== "invoices" || f.key !== "item"),
    [kind, has],
  );
  const cells = useMemo(() => (file ? parseCsv(file.text) : []), [file]);
  const width = useMemo(() => cells.slice(0, 50).reduce((n, r) => Math.max(n, r.length), 0), [cells]);
  const mapped = useMemo(() => (mapping ? mapImportRows(fields, cells, mapping) : null), [fields, cells, mapping]);
  // One row per line: rows with the same number are one document.
  const grouped = useMemo(
    () => (mapped && isLineKind(kind) ? groupImportRows(kind, fields, mapped.rows) : null),
    [kind, fields, mapped],
  );
  // A file with these column names maps itself.
  const template = useMemo(
    () =>
      `data:text/csv;charset=utf-8,${encodeURIComponent(
        toCsv(
          fields.map((f) => f.label),
          [],
        ),
      )}`,
    [fields],
  );

  async function choose(f: File | undefined) {
    setCheck(null);
    setCheckError(null);
    setFileError(null);
    setFile(null);
    setMapping(null);
    if (!f) return;
    if (f.size > MAX_IMPORT_BYTES) return setFileError("The file is larger than 1 MB. Split it into smaller files.");
    const text = decodeTextFile(await f.arrayBuffer());
    const rows = parseCsv(text);
    if (rows.length === 0) return setFileError("The file is empty.");
    if (rows.length > MAX_IMPORT_ROWS + 1) {
      return setFileError(
        `The file has more than ${MAX_IMPORT_ROWS.toLocaleString("en-US")} rows. Split it into smaller files.`,
      );
    }
    setFile({ name: f.name, text });
    setMapping(guessImportMapping(fields, rows));
  }

  function change(patch: Partial<ImportMapping>) {
    setCheck(null);
    setCheckError(null);
    setMapping((m) => (m ? { ...m, ...patch } : m));
  }

  function runCheck() {
    if (!file || !mapping) return;
    startCheck(async () => {
      const result = await checkRecordImportAction(kind, { text: file.text, mapping, openingDate });
      if ("error" in result) {
        setCheck(null);
        setCheckError(result.error);
      } else {
        setCheckError(null);
        setCheck(result.check);
      }
    });
  }

  const header = mapping?.hasHeader ? cells[0] : undefined;
  const columnName = (i: number) => {
    const name = header?.[i]?.trim();
    const sample = cells[mapping?.hasHeader ? 1 : 0]?.[i]?.trim();
    return name ? name : `Column ${i + 1}${sample ? ` (${sample.slice(0, 20)})` : ""}`;
  };
  const columns = Array.from({ length: width }, (_, i) => i);
  const shown = fields.filter((f) => mapping && (mapping.columns[f.key] ?? null) !== null);
  const needed = fields.filter((f) => f.required);
  const neededText = new Intl.ListFormat("en", { type: "conjunction" }).format(
    needed.map((f) => f.label.toLowerCase()),
  );
  const nameChosen = mapping !== null && needed.every((f) => (mapping.columns[f.key] ?? null) !== null);
  // What the browser can tell without the server: missing cells, and rows of one document that disagree.
  const local = [...(mapped?.errors ?? []), ...(nameChosen ? (grouped?.errors ?? []) : [])].sort(
    (a, b) => a.row - b.row,
  );
  const errors = check?.errors.length ? check.errors : local;
  const dated = fields.some((f) => f.date);
  const opening = isOpeningKind(kind);
  const ready =
    mapped !== null &&
    nameChosen &&
    local.length === 0 &&
    mapped.rows.length > 0 &&
    !check?.errors.length &&
    (!opening || openingDate !== "");

  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-6">
      <ModalFromField />
      <FormError state={state} />
      <section>
        <BoxTitle>1. Choose the file</BoxTitle>
        <Card className="p-4">
          <label className={label} htmlFor="import-file">CSV file</label>
          <input
            id="import-file"
            type="file"
            accept=".csv,.txt,text/csv,text/plain"
            onChange={(e) => void choose(e.target.files?.[0])}
            className="block text-sm text-slate-700 file:mr-3 file:rounded-md file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-slate-700 hover:file:bg-slate-50"
          />
          <p className="mt-2 text-xs text-slate-500">
            {isLineKind(kind)
              ? `One line per row; rows with the same ${fields[0].label.toLowerCase()} are one ${names.one}.`
              : `One ${names.one} per row.`}{" "}
            Up to {MAX_IMPORT_ROWS.toLocaleString("en-US")} rows. Columns it can hold:{" "}
            {fields.map((f) => f.label).join(", ")}. Only the {neededText} {needed.length === 1 ? "is" : "are"} needed.{" "}
            <a href={template} download={`${kind}-template.csv`} className="font-medium text-slate-700 underline">
              Download an empty template
            </a>
          </p>
          {fileError && (
            <p role="alert" className="mt-2 text-sm text-red-700">
              {fileError}
            </p>
          )}
        </Card>
      </section>

      {file && mapping && mapped && (
        <>
          <input type="hidden" name="fileName" value={file.name} />
          <input type="hidden" name="text" value={file.text} />
          <input type="hidden" name="mapping" value={JSON.stringify(mapping)} />

          {opening && (
            <section>
              <BoxTitle>Opening date</BoxTitle>
              <Card className="p-4">
                <label className={label} htmlFor="import-opening-date">Opening date</label>
                <input
                  id="import-opening-date"
                  name="openingDate"
                  type="date"
                  required
                  value={openingDate}
                  onChange={(e) => {
                    setCheck(null);
                    setCheckError(null);
                    setOpeningDate(e.target.value);
                  }}
                  className={`${input} max-w-xs`}
                />
                <p className="mt-1 text-xs text-slate-500">
                  The day the books start here (or the day before). Everything in the file is posted on this date; it
                  must be in an open period.
                </p>
              </Card>
            </section>
          )}

          <section>
            <BoxTitle>2. Which column is which</BoxTitle>
            <Card className="space-y-4 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={mapping.hasHeader}
                    onChange={(e) => change({ hasHeader: e.target.checked })}
                  />{" "}
                  The first row holds column names
                </label>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {fields.map((f) => {
                  const value = mapping.columns[f.key] ?? null;
                  return (
                    <div key={f.key}>
                      <label className={label} htmlFor={`map-${f.key}`}>
                        {f.label}
                      </label>
                      <select
                        id={`map-${f.key}`}
                        value={value === null ? "" : String(value)}
                        onChange={(e) =>
                          change({
                            columns: {
                              ...mapping.columns,
                              [f.key]: e.target.value === "" ? null : Number(e.target.value),
                            },
                          })
                        }
                        className={input}
                      >
                        <option value="">{f.required ? "Select a column…" : "Not in the file"}</option>
                        {columns.map((i) => (
                          <option key={i} value={i}>
                            {columnName(i)}
                          </option>
                        ))}
                      </select>
                      {f.help && <p className="mt-1 text-xs text-slate-500">{f.help}</p>}
                    </div>
                  );
                })}
                {dated && (
                  <div>
                    <label className={label} htmlFor="map-date-format">Date format</label>
                    <select
                      id="map-date-format"
                      value={mapping.dateFormat}
                      onChange={(e) => change({ dateFormat: e.target.value as DateFormat })}
                      className={input}
                    >
                      {DATE_FORMATS.map((f) => (
                        <option key={f} value={f}>
                          {DATE_FORMAT_LABELS[f]}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {(kind === "items" || isDocumentKind(kind)) && (
                  <div>
                    <label className={label} htmlFor="map-decimal">Decimal mark</label>
                    <select
                      id="map-decimal"
                      value={mapping.decimal}
                      onChange={(e) => change({ decimal: e.target.value as "." | "," })}
                      className={input}
                    >
                      <option value=".">Point (1,234.56)</option>
                      <option value=",">Comma (1.234,56)</option>
                    </select>
                  </div>
                )}
              </div>
            </Card>
          </section>

          <section>
            <BoxTitle>3. Check the rows</BoxTitle>
            <Card className="overflow-x-auto">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
                <div className="text-sm text-slate-700">
                  <span className="font-semibold text-slate-900">{mapped.rows.length}</span> row
                  {mapped.rows.length === 1 ? "" : "s"} read
                  {grouped && nameChosen && grouped.documents.length > 0 && (
                    <>
                      {" · "}
                      <span className="font-semibold text-slate-900">{grouped.documents.length}</span>{" "}
                      {grouped.documents.length === 1 ? names.one : names.many}
                    </>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  {check && check.errors.length === 0 && (
                    <span role="status" className="text-slate-700">
                      <span className="font-semibold text-emerald-700">{check.imported} new</span>
                      {check.skipped > 0 && ` · ${check.skipped} already there, will be skipped`}
                    </span>
                  )}
                  {checkError && (
                    <span role="alert" className="text-red-700">
                      {checkError}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={runCheck}
                    disabled={checking || !nameChosen || mapped.rows.length === 0}
                    className={btn.secondary}
                  >
                    {checking ? "Checking…" : "Check the file"}
                  </button>
                </div>
              </div>
              {errors.length > 0 && (
                <ul role="alert" className="border-b border-red-100 bg-red-50 px-4 py-3 text-sm text-red-800">
                  {errors.slice(0, 8).map((e) => (
                    <li key={`${e.row}-${e.message}`}>
                      Row {e.row}: {e.message}
                    </li>
                  ))}
                  {errors.length > 8 && <li>…and {errors.length - 8} more.</li>}
                  <li className="mt-1 text-red-700">
                    Fix the file or the columns above. Nothing is imported while a row can&apos;t be saved.
                  </li>
                </ul>
              )}
              {check && check.notes.length > 0 && (
                <ul role="status" className="border-b border-slate-200 bg-slate-100 px-4 py-3 text-sm text-slate-900">
                  <li className="font-medium">Already here under another name (nothing is changed):</li>
                  {check.notes.slice(0, 8).map((n) => (
                    <li key={`${n.row}-${n.message}`}>
                      Row {n.row}: {n.message}
                    </li>
                  ))}
                  {check.notes.length > 8 && <li>…and {check.notes.length - 8} more.</li>}
                </ul>
              )}
              <table className="w-full">
                <thead className="border-b border-slate-200">
                  <tr>
                    <th className={th}>Row</th>
                    {shown.map((f) => (
                      <th key={f.key} className={th}>
                        {f.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {mapped.rows.slice(0, 15).map((r) => (
                    <tr key={r.row}>
                      <td className={`${td} tabular-nums text-slate-500`}>{r.row}</td>
                      {shown.map((f) => (
                        <td key={f.key} className={`${td} ${f.key === "name" ? "font-medium text-slate-900" : ""}`}>
                          {r.values[f.key]}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {mapped.rows.length > 15 && (
                <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">
                  Showing the first 15 of {mapped.rows.length} rows.
                </p>
              )}
              {!nameChosen && (
                <p className="px-4 py-6 text-center text-sm text-slate-500">
                  Choose the {needed.length === 1 ? "column that holds" : "columns that hold"} the {neededText}.
                </p>
              )}
            </Card>
          </section>

          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="max-w-2xl text-sm text-neutral-500">
              <WhatItDoes kind={kind} />
            </p>
            <div className="flex flex-wrap gap-2">
              <ModalCancel className={btn.secondary} />
              <button type="submit" disabled={!ready || pending} className={btn.primary}>
                {pending
                  ? "Importing…"
                  : check && check.errors.length === 0
                    ? `Import ${check.imported} ${names.draft ? "draft " : ""}${check.imported === 1 ? names.one : names.many}`
                    : `Import ${names.many}`}
              </button>
            </div>
          </div>
        </>
      )}
    </form>
  );
}
