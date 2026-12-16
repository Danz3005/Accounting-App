"use client";

import { useActionState, useState } from "react";
import { postOpeningBalancesAction } from "@/app/actions/opening";
import { decodeTextFile } from "@/lib/imports/values";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { formatMoney, money } from "@/lib/money";
import { readTrialBalance } from "@/lib/opening/trial-balance";
import { FormError, submitWithoutReset } from "@/components/action-form";
import { BoxTitle, btn, input, label, rowGroup, td, tdRight, th, thRight } from "@/components/ui";

type AccountRow = { id: number; code: string; name: string; type: string; currency: string | null };
type Typed = { debit: string; credit: string; foreign: string };

const TYPE_LABELS: Record<string, string> = {
  asset: "Assets",
  liability: "Liabilities",
  equity: "Equity",
  income: "Income (this year so far)",
  expense: "Expenses (this year so far)",
};
const TYPE_ORDER = ["asset", "liability", "equity", "income", "expense"];

const amountOf = (text: string) => (text.trim() === "" ? money(0) : parseQuantityLike(text));

/** The old system's trial balance, one debit or credit per account. The difference goes to the opening balance account. */
export function BalancesForm({
  accounts,
  excluded,
  openingAccount,
  defaultDate,
  base,
}: {
  accounts: AccountRow[];
  /** Accounts fed by documents (receivable, payable, stock): shown as a note, not typed here. */
  excluded: AccountRow[];
  openingAccount: { code: string; name: string };
  defaultDate: string;
  base: string;
}) {
  const [state, action, pending] = useActionState(postOpeningBalancesAction, null);
  const [date, setDate] = useState(defaultDate);
  const [notes, setNotes] = useState("");
  const [typed, setTyped] = useState<Record<number, Typed>>({});
  const [fromFile, setFromFile] = useState<{
    error?: string;
    filled?: number;
    unknown?: string[];
    excluded?: string[];
  } | null>(null);
  const get = (id: number): Typed => typed[id] ?? { debit: "", credit: "", foreign: "" };
  const set = (id: number, patch: Partial<Typed>) => setTyped((t) => ({ ...t, [id]: { ...get(id), ...patch } }));

  /** Fills the form from a trial balance file. Nothing is posted: the balances are checked and posted like typed ones. */
  async function fill(f: File | undefined) {
    setFromFile(null);
    if (!f) return;
    if (f.size > 1_000_000) return setFromFile({ error: "The file is larger than 1 MB." });
    const read = readTrialBalance(
      decodeTextFile(await f.arrayBuffer()),
      accounts,
      excluded.map((a) => a.code),
    );
    if (read.error) return setFromFile({ error: read.error });
    setTyped((t) => {
      const next = { ...t };
      for (const [id, sides] of Object.entries(read.balances)) {
        next[Number(id)] = { foreign: t[Number(id)]?.foreign ?? "", ...sides };
      }
      return next;
    });
    setFromFile({ filled: Object.keys(read.balances).length, unknown: read.unknown, excluded: read.excluded });
  }

  let totalDebit = money(0);
  let totalCredit = money(0);
  let invalid = false;
  const filled: AccountRow[] = [];
  const problems: Record<number, string> = {};
  for (const a of accounts) {
    const v = get(a.id);
    if (v.debit.trim() === "" && v.credit.trim() === "" && v.foreign.trim() === "") continue;
    const d = amountOf(v.debit);
    const c = amountOf(v.credit);
    if (!d || !c) problems[a.id] = "Not a valid amount";
    else if (d.gt(0) && c.gt(0)) problems[a.id] = "A debit or a credit, not both";
    else if (d.isZero() && c.isZero()) problems[a.id] = "Enter the balance";
    else if (a.currency && !(parseQuantityLike(v.foreign)?.gt(0) ?? false))
      problems[a.id] = `Enter the balance in ${a.currency} too`;
    if (problems[a.id]) {
      invalid = true;
      continue;
    }
    totalDebit = totalDebit.plus(d!);
    totalCredit = totalCredit.plus(c!);
    filled.push(a);
  }
  const difference = totalDebit.minus(totalCredit);
  const payload = JSON.stringify({
    date,
    notes,
    lines: accounts
      .filter((a) => filled.includes(a) || problems[a.id])
      .map((a) => ({
        accountId: a.id,
        debit: get(a.id).debit,
        credit: get(a.id).credit,
        foreignAmount: get(a.id).foreign,
      })),
  });
  const canPost = date !== "" && !invalid && filled.length > 0;
  const serverErrors = state?.lineErrors ?? {};
  const errorFor = (a: AccountRow) => {
    if (problems[a.id]) return problems[a.id];
    const row = accounts.filter((x) => filled.includes(x) || problems[x.id]).indexOf(a);
    return row >= 0 ? serverErrors[row] : undefined;
  };
  const groups = TYPE_ORDER.map((type) => ({ type, rows: accounts.filter((a) => a.type === type) })).filter(
    (g) => g.rows.length > 0,
  );

  return (
    <form
      onSubmit={(e) => {
        if (
          !window.confirm("Post these opening balances? The journal entry can't be edited afterwards, only voided.")
        ) {
          e.preventDefault();
          return;
        }
        submitWithoutReset(action)(e);
      }}
      className="space-y-6"
    >
      <input type="hidden" name="payload" value={payload} />
      <FormError state={state} />
      <section>
        <BoxTitle>Details</BoxTitle>
        <div className="grid grid-cols-1 gap-4 rounded-[10px] border border-slate-300 bg-white p-4 sm:grid-cols-6">
          <div className="sm:col-span-2">
            <label className={label} htmlFor="opening-date">Opening date</label>
            <input
              id="opening-date"
              type="date"
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className={input}
            />
            <p className="mt-1 text-xs text-slate-500">
              The day your books start here, or the day before. Its period must be open.
            </p>
          </div>
          <div className="sm:col-span-4">
            <label className={label} htmlFor="opening-notes">Note</label>
            <input
              id="opening-notes"
              value={notes}
              maxLength={1000}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Trial balance from the old system at 31 December"
              className={input}
            />
          </div>
        </div>
      </section>

      <section>
        <BoxTitle>Fill in from a file</BoxTitle>
        <div className="rounded-[10px] border border-slate-300 bg-white p-4">
          <label className={label} htmlFor="trial-balance-file">Trial balance CSV (optional)</label>
          <input
            id="trial-balance-file"
            type="file"
            accept=".csv,.txt,text/csv,text/plain"
            onChange={(e) => void fill(e.target.files?.[0])}
            className="block text-sm text-slate-700 file:mr-3 file:rounded-md file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-slate-700 hover:file:bg-slate-50"
          />
          <p className="mt-2 text-xs text-slate-500">
            The old system&apos;s trial balance with a Code column (the account codes used here) and Debit and Credit
            columns, or one Balance column. It only fills in the boxes below; check them, then post.
          </p>
          {fromFile?.error && (
            <p role="alert" className="mt-2 text-sm text-red-700">
              {fromFile.error}
            </p>
          )}
          {fromFile?.filled !== undefined && (
            <div role="status" className="mt-2 space-y-1 text-sm">
              <p className="text-emerald-700">
                Filled in {fromFile.filled} account{fromFile.filled === 1 ? "" : "s"}.
              </p>
              {fromFile.unknown && fromFile.unknown.length > 0 && (
                <p className="text-amber-800">
                  Not in your chart of accounts, so left out: {fromFile.unknown.slice(0, 20).join(", ")}
                  {fromFile.unknown.length > 20 && ` and ${fromFile.unknown.length - 20} more`}. Add the accounts first,
                  or type their balances on another account.
                </p>
              )}
              {fromFile.excluded && fromFile.excluded.length > 0 && (
                <p className="text-slate-500">
                  Left out because they come over as documents or stock: {fromFile.excluded.join(", ")}.
                </p>
              )}
            </div>
          )}
        </div>
      </section>

      <section>
        <BoxTitle>Balances</BoxTitle>
        <div className="overflow-x-auto rounded-[10px] border border-slate-300 bg-white">
          <table className="w-full min-w-[560px]">
            <thead>
              <tr>
                <th className={th}>Account</th>
                <th className={`${thRight} w-40`}>Debit ({base})</th>
                <th className={`${thRight} w-40`}>Credit ({base})</th>
              </tr>
            </thead>
            {groups.map((g) => (
              <tbody key={g.type} className="divide-y divide-slate-100 border-t border-slate-200">
                <tr className={rowGroup}>
                  <td className={td} colSpan={3}>
                    {TYPE_LABELS[g.type] ?? g.type}
                  </td>
                </tr>
                {g.rows.map((a) => {
                  const v = get(a.id);
                  const error = errorFor(a);
                  return (
                    <tr key={a.id}>
                      <td className={td}>
                        <span className="font-medium text-slate-900">{a.code}</span> · {a.name}
                        {a.currency && (
                          <span className="ml-3 inline-flex items-center gap-2 text-xs text-slate-500">
                            <label htmlFor={`f-${a.id}`}>Balance in {a.currency}</label>
                            <input
                              id={`f-${a.id}`}
                              inputMode="decimal"
                              autoComplete="off"
                              value={v.foreign}
                              onChange={(e) => set(a.id, { foreign: e.target.value })}
                              className={`${input} w-32 text-right tabular-nums`}
                            />
                          </span>
                        )}
                        {error && <span className="ml-3 text-xs text-red-700">{error}</span>}
                      </td>
                      {(["debit", "credit"] as const).map((side) => (
                        <td key={side} className={tdRight}>
                          <input
                            aria-label={`${a.code} ${a.name} ${side}`}
                            inputMode="decimal"
                            autoComplete="off"
                            value={v[side]}
                            onChange={(e) => set(a.id, { [side]: e.target.value })}
                            aria-invalid={error ? true : undefined}
                            className={`${input} text-right tabular-nums`}
                          />
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            ))}
            <tfoot className="border-t-2 border-slate-300 bg-slate-50 text-sm">
              <tr>
                <td className={`${td} font-semibold`}>Total typed</td>
                <td className={`${tdRight} font-semibold tabular-nums`}>{formatMoney(totalDebit)}</td>
                <td className={`${tdRight} font-semibold tabular-nums`}>{formatMoney(totalCredit)}</td>
              </tr>
              <tr>
                <td className={td}>
                  {openingAccount.code} · {openingAccount.name}
                  <span className="ml-2 text-xs text-slate-500">
                    {difference.isZero() ? "nothing left over: the balances agree" : "takes the difference"}
                  </span>
                </td>
                <td className={`${tdRight} tabular-nums`}>{difference.lt(0) ? formatMoney(difference.neg()) : ""}</td>
                <td className={`${tdRight} tabular-nums`}>{difference.gt(0) ? formatMoney(difference) : ""}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      {excluded.length > 0 && (
        <p className="max-w-3xl text-sm text-slate-500">
          Not typed here: {excluded.map((a) => `${a.code} ${a.name}`).join(", ")}. They are built from the unpaid
          invoices and bills and the opening stock you enter, which post against {openingAccount.code}{" "}
          {openingAccount.name} too. Once those are in, the difference above is cancelled out.
        </p>
      )}

      <div className="flex justify-end">
        <button type="submit" disabled={pending || !canPost} className={btn.primary}>
          {pending ? "Posting…" : "Post opening balances"}
        </button>
      </div>
    </form>
  );
}
