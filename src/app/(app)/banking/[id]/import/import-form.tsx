"use client";

import { useActionState, useMemo, useState, useTransition } from "react";
import { importStatementAction, previewImportAction } from "@/app/actions/banking";
import {
  decodeStatementFile,
  detectStatementFormat,
  guessQifOptions,
  parseOfx,
  parseQif,
  QIF_DATE_FORMATS,
  STATEMENT_FORMAT_LABELS,
  type QifOptions,
  type StatementFormat,
  type StatementInfo,
} from "@/lib/banking/formats";
import {
  DATE_FORMAT_LABELS,
  DATE_FORMATS,
  guessMapping,
  mapStatementRows,
  MAX_STATEMENT_BYTES,
  MAX_STATEMENT_ROWS,
  type CsvMapping,
  type MappedStatement,
} from "@/lib/banking/mapping";
import { parseCsv } from "@/lib/csv";
import { formatDate } from "@/lib/dates";
import { FormError, submitWithoutReset } from "@/components/action-form";
import { Amount, btn, Card, input, label, td, tdRight, th, thRight } from "@/components/ui";

type Check = { newCount: number; duplicateCount: number; blankCount: number; errorCount: number };

const QIF_DATE_LABELS: Record<QifOptions["dateFormat"], string> = {
  mdy: "Month / Day / Year (01/31/2026)",
  dmy: "Day / Month / Year (31/01/2026)",
  ymd: "Year - Month - Day (2026-01-31)",
};

const tail = (account: string) => account.replace(/\s/g, "").slice(-4);

/**
 * Choose a statement file, look at the result, import. A CSV file needs to be
 * told which column is which; OFX / QFX and QIF files say so themselves.
 */
export function ImportForm({
  bankAccountId,
  savedMapping,
  accountCurrency,
  numberTail,
}: {
  bankAccountId: number;
  savedMapping: CsvMapping | null;
  /** The currency the bank account's amounts are in. */
  accountCurrency: string;
  numberTail: string | null;
}) {
  const [state, action, pending] = useActionState(importStatementAction.bind(null, bankAccountId), null);
  const [file, setFile] = useState<{ name: string; text: string; format: StatementFormat } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [mapping, setMapping] = useState<CsvMapping | null>(null);
  const [qif, setQif] = useState<{ options: QifOptions; ambiguous: boolean } | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [checking, startCheck] = useTransition();

  const cells = useMemo(() => (file?.format === "csv" ? parseCsv(file.text) : []), [file]);
  const width = useMemo(() => cells.slice(0, 50).reduce((n, r) => Math.max(n, r.length), 0), [cells]);
  const statement = useMemo(() => {
    if (file?.format === "ofx") return parseOfx(file.text);
    if (file?.format === "qif" && qif) return parseQif(file.text, qif.options);
    return null;
  }, [file, qif]);
  const mapped: MappedStatement | null = useMemo(
    () => (file?.format === "csv" ? (mapping ? mapStatementRows(cells, mapping) : null) : statement),
    [file, cells, mapping, statement],
  );
  const info: StatementInfo | null = statement?.info ?? null;

  async function choose(f: File | undefined) {
    setCheck(null);
    setCheckError(null);
    setFileError(null);
    setFile(null);
    setMapping(null);
    setQif(null);
    if (!f) return;
    if (f.size > MAX_STATEMENT_BYTES) return setFileError("The file is larger than 1 MB. Export a shorter period from your bank.");
    const text = decodeStatementFile(await f.arrayBuffer());
    const tooLong = `The file has more than ${MAX_STATEMENT_ROWS} rows. Export a shorter period from your bank.`;
    const format = detectStatementFormat(text);
    if (format === "ofx" || format === "qif") {
      const guess = format === "qif" ? guessQifOptions(text) : null;
      const read = guess ? parseQif(text, guess.options) : parseOfx(text);
      if (read.fileError) return setFileError(read.fileError);
      if (read.rows.length + read.errors.length + read.blank === 0) return setFileError("The file has no transactions.");
      if (read.rows.length + read.errors.length > MAX_STATEMENT_ROWS) return setFileError(tooLong);
      setFile({ name: f.name, text, format });
      setQif(guess);
      return;
    }
    const rows = parseCsv(text);
    if (rows.length === 0) return setFileError("The file is empty.");
    if (rows.length > MAX_STATEMENT_ROWS + 1) return setFileError(tooLong);
    const columns = rows.slice(0, 50).reduce((n, r) => Math.max(n, r.length), 0);
    if (columns < 2) {
      return setFileError("This doesn't look like a statement file. Download the statement as CSV, OFX, QFX or QIF.");
    }
    // The mapping used last time, when the file still has that many columns.
    const used = savedMapping
      ? [savedMapping.dateColumn, savedMapping.descriptionColumn, savedMapping.referenceColumn, savedMapping.amountColumn, savedMapping.inColumn, savedMapping.outColumn]
      : [];
    const fits = savedMapping !== null && used.every((c) => c === null || c < columns);
    setFile({ name: f.name, text, format });
    setMapping(fits ? savedMapping : guessMapping(rows));
  }

  function change(patch: Partial<CsvMapping>) {
    setCheck(null);
    setCheckError(null);
    setMapping((m) => (m ? { ...m, ...patch } : m));
  }

  function changeQif(patch: Partial<QifOptions>) {
    setCheck(null);
    setCheckError(null);
    setQif((q) => (q ? { options: { ...q.options, ...patch }, ambiguous: false } : q));
  }

  // What the server needs besides the file: the columns of a CSV, the date and number style of a QIF.
  const settings = file?.format === "csv" ? mapping : file?.format === "qif" ? (qif?.options ?? null) : null;

  function runCheck() {
    if (!file || !mapped) return;
    startCheck(async () => {
      const result = await previewImportAction(bankAccountId, { text: file.text, mapping: settings });
      if ("error" in result) {
        setCheck(null);
        setCheckError(result.error);
      } else {
        setCheckError(null);
        const p = result.preview;
        setCheck({ newCount: p.newCount, duplicateCount: p.duplicateCount, blankCount: p.blankCount, errorCount: p.errors.length });
      }
    });
  }

  const header = mapping?.hasHeader ? cells[0] : undefined;
  const columnName = (i: number) => {
    const name = header?.[i]?.trim();
    const sample = cells[mapping?.hasHeader ? 1 : 0]?.[i]?.trim();
    return name ? `${name}` : `Column ${i + 1}${sample ? ` (${sample.slice(0, 20)})` : ""}`;
  };
  const columns = Array.from({ length: width }, (_, i) => i);
  const columnSelect = (
    id: string,
    title: string,
    value: number | null,
    onChange: (v: number | null) => void,
    optional = false,
  ) => (
    <div>
      <label className={label} htmlFor={id}>{title}</label>
      <select
        id={id}
        value={value === null ? "" : String(value)}
        onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
        className={input}
      >
        {(optional || value === null) && <option value="">{optional ? "None" : "Select a column…"}</option>}
        {columns.map((i) => (
          <option key={i} value={i}>
            {columnName(i)}
          </option>
        ))}
      </select>
    </div>
  );

  const wrongCurrency = info?.currency && info.currency !== accountCurrency ? info.currency : null;
  const otherAccount = info?.account && numberTail && !info.account.replace(/\s/g, "").endsWith(numberTail) ? info.account : null;
  const ready = mapped !== null && mapped.errors.length === 0 && mapped.rows.length > 0 && !wrongCurrency;

  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-6">
      <FormError state={state} />
      <Card className="p-4">
        <label className={label} htmlFor="statement-file">Statement file (CSV, OFX, QFX or QIF)</label>
        <input
          id="statement-file"
          type="file"
          accept=".csv,.txt,.ofx,.qfx,.qif,text/csv,text/plain"
          onChange={(e) => void choose(e.target.files?.[0])}
          className="block text-sm text-slate-700 file:mr-3 file:rounded-md file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-slate-700 hover:file:bg-slate-50"
        />
        <p className="mt-2 text-xs text-slate-500">
          Download the statement from your online banking. OFX or QFX (often called &quot;Money&quot; or &quot;Quicken&quot;) needs
          no setup; for CSV you say once which column is which. Up to 1 MB and {MAX_STATEMENT_ROWS.toLocaleString("en-US")} rows; rows
          imported before are skipped, so overlapping periods are fine.
        </p>
        {fileError && <p role="alert" className="mt-2 text-sm text-red-700">{fileError}</p>}
      </Card>

      {file && mapped && (
        <>
          <input type="hidden" name="fileName" value={file.name} />
          <input type="hidden" name="text" value={file.text} />
          <input type="hidden" name="mapping" value={JSON.stringify(settings)} />

          {file.format !== "csv" && info && (
            <Card className="space-y-3 p-4">
              <h2 className="text-sm font-semibold text-slate-900">{STATEMENT_FORMAT_LABELS[file.format]} file</h2>
              {file.format === "ofx" && (
                <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
                  <div>
                    <dt className="text-xs text-slate-500">Account in the file</dt>
                    <dd className="text-slate-900">{info.account ? `···${tail(info.account)}` : "Not given"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Currency</dt>
                    <dd className="text-slate-900">{info.currency ?? "Not given"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Period</dt>
                    <dd className="text-slate-900">
                      {info.from && info.to ? `${formatDate(info.from)} – ${formatDate(info.to)}` : "Not given"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-500">Closing balance</dt>
                    <dd className="text-slate-900">
                      {info.closingBalance ? <Amount value={info.closingBalance} /> : "Not given"}
                      {info.closingBalance && info.closingDate && (
                        <span className="text-slate-500"> on {formatDate(info.closingDate)}</span>
                      )}
                    </dd>
                  </div>
                </dl>
              )}
              {file.format === "qif" && qif && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <label className={label} htmlFor="qif-date-format">Date format</label>
                    <select
                      id="qif-date-format"
                      value={qif.options.dateFormat}
                      onChange={(e) => changeQif({ dateFormat: e.target.value as QifOptions["dateFormat"] })}
                      className={input}
                    >
                      {QIF_DATE_FORMATS.map((f) => (
                        <option key={f} value={f}>
                          {QIF_DATE_LABELS[f]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={label} htmlFor="qif-decimal">Decimal mark</label>
                    <select
                      id="qif-decimal"
                      value={qif.options.decimal}
                      onChange={(e) => changeQif({ decimal: e.target.value as "." | "," })}
                      className={input}
                    >
                      <option value=".">Point (1,234.56)</option>
                      <option value=",">Comma (1.234,56)</option>
                    </select>
                  </div>
                  {qif.ambiguous && (
                    <p role="status" className="self-end pb-2 text-sm text-amber-800 sm:col-span-2">
                      These dates fit more than one day and month order. Check the dates below against your statement.
                    </p>
                  )}
                </div>
              )}
              {wrongCurrency && (
                <p role="alert" className="text-sm text-red-700">
                  The file is in {wrongCurrency}, but this bank account is in {accountCurrency}. Choose the {wrongCurrency} account.
                </p>
              )}
              {otherAccount && (
                <p role="status" className="text-sm text-amber-800">
                  The file is for account ···{tail(otherAccount)}, but this bank account ends in {numberTail}. Check that it is the
                  right file.
                </p>
              )}
              {info.notes.map((n) => (
                <p key={n} className="text-sm text-slate-500">{n}</p>
              ))}
            </Card>
          )}

          {mapping && (
          <Card className="space-y-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-slate-900">Which column is which</h2>
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={mapping.hasHeader} onChange={(e) => change({ hasHeader: e.target.checked })} /> The
                first row holds column names
              </label>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {columnSelect("map-date", "Date", mapping.dateColumn, (v) => change({ dateColumn: v ?? 0 }))}
              <div>
                <label className={label} htmlFor="map-date-format">Date format</label>
                <select
                  id="map-date-format"
                  value={mapping.dateFormat}
                  onChange={(e) => change({ dateFormat: e.target.value as CsvMapping["dateFormat"] })}
                  className={input}
                >
                  {DATE_FORMATS.map((f) => (
                    <option key={f} value={f}>
                      {DATE_FORMAT_LABELS[f]}
                    </option>
                  ))}
                </select>
              </div>
              {columnSelect("map-description", "Description", mapping.descriptionColumn, (v) => change({ descriptionColumn: v ?? 0 }))}
              {columnSelect("map-reference", "Reference", mapping.referenceColumn, (v) => change({ referenceColumn: v }), true)}
            </div>
            <div className="grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className={label} htmlFor="map-mode">Amounts are in</label>
                <select
                  id="map-mode"
                  value={mapping.amountMode}
                  onChange={(e) =>
                    change(
                      e.target.value === "split"
                        ? { amountMode: "split", amountColumn: null, flipSign: false }
                        : { amountMode: "single", inColumn: null, outColumn: null },
                    )
                  }
                  className={input}
                >
                  <option value="single">One column (minus is money out)</option>
                  <option value="split">Two columns (money in, money out)</option>
                </select>
              </div>
              {mapping.amountMode === "single" ? (
                <>
                  {columnSelect("map-amount", "Amount", mapping.amountColumn, (v) => change({ amountColumn: v }))}
                  <label className="flex items-center gap-2 self-end pb-2 text-sm text-slate-700">
                    <input type="checkbox" checked={mapping.flipSign} onChange={(e) => change({ flipSign: e.target.checked })} />
                    Positive amounts are money out
                  </label>
                </>
              ) : (
                <>
                  {columnSelect("map-in", "Money in", mapping.inColumn, (v) => change({ inColumn: v }))}
                  {columnSelect("map-out", "Money out", mapping.outColumn, (v) => change({ outColumn: v }))}
                </>
              )}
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
            </div>
          </Card>
          )}

          <Card className="overflow-x-auto">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
              <div className="text-sm text-slate-700">
                <span className="font-semibold text-slate-900">{mapped.rows.length}</span> row{mapped.rows.length === 1 ? "" : "s"} read
                {mapped.blank > 0 && <span className="text-slate-500"> · {mapped.blank} without an amount left out</span>}
                {mapped.errors.length > 0 && (
                  <span className="text-red-700">
                    {" "}
                    · {mapped.errors.length} row{mapped.errors.length === 1 ? "" : "s"} can&apos;t be read
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3 text-sm">
                {check && (
                  <span role="status" className="text-slate-700">
                    <span className="font-semibold text-emerald-700">{check.newCount} new</span>
                    {check.duplicateCount > 0 && ` · ${check.duplicateCount} already imported, will be skipped`}
                  </span>
                )}
                {checkError && <span role="alert" className="text-red-700">{checkError}</span>}
                <button type="button" onClick={runCheck} disabled={checking || !ready} className={btn.secondary}>
                  {checking ? "Checking…" : "Check for rows already imported"}
                </button>
              </div>
            </div>
            {mapped.errors.length > 0 && (
              <ul className="border-b border-red-100 bg-red-50 px-4 py-3 text-sm text-red-800">
                {mapped.errors.slice(0, 8).map((e) => (
                  <li key={e.row}>
                    Row {e.row}: {e.message}
                  </li>
                ))}
                {mapped.errors.length > 8 && <li>…and {mapped.errors.length - 8} more.</li>}
                <li className="mt-1 text-red-700">
                  {file.format === "ofx" ? "Download the file again, or fix it." : "Change the settings above, or fix the file."} Nothing
                  is imported while a row can&apos;t be read.
                </li>
              </ul>
            )}
            <table className="w-full">
              <thead className="bg-slate-50">
                <tr>
                  <th className={th}>Row</th>
                  <th className={th}>Date</th>
                  <th className={th}>Description</th>
                  <th className={th}>Reference</th>
                  <th className={thRight}>Money in</th>
                  <th className={thRight}>Money out</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {mapped.rows.slice(0, 15).map((r) => (
                  <tr key={r.row}>
                    <td className={`${td} tabular-nums text-slate-400`}>{r.row}</td>
                    <td className={`${td} whitespace-nowrap`}>{formatDate(r.date)}</td>
                    <td className={td}>{r.description}</td>
                    <td className={`${td} text-slate-500`}>{r.reference}</td>
                    <td className={tdRight}>{!r.amount.startsWith("-") && <Amount value={r.amount} />}</td>
                    <td className={tdRight}>{r.amount.startsWith("-") && <Amount value={r.amount.slice(1)} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {mapped.rows.length > 15 && (
              <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">
                Showing the first 15 of {mapped.rows.length} rows.
              </p>
            )}
            {mapped.rows.length === 0 && mapped.errors.length === 0 && (
              <p className="px-4 py-6 text-center text-sm text-slate-500">
                No rows with an amount.{file.format === "csv" && " Check the amount column."}
              </p>
            )}
          </Card>

          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="max-w-2xl text-sm text-slate-500">
              Importing posts nothing. The rows are listed on the bank account, where each is matched to an entry in the books,
              added, or ignored.{file.format === "csv" && " The mapping is remembered for this account."}
            </p>
            <button type="submit" disabled={!ready || pending} className={btn.primary}>
              {pending ? "Importing…" : check ? `Import ${check.newCount} row${check.newCount === 1 ? "" : "s"}` : "Import statement"}
            </button>
          </div>
        </>
      )}
    </form>
  );
}
