"use client";

import { useActionState, useId, useMemo, useState } from "react";
import { saveEntryAction } from "@/app/actions/ledger";
import type { AccountType } from "@/db/schema";
import { formatMoney, isValidAmount, money, normalizeAmountText, sum } from "@/lib/money";
import { FormError, submitWithoutReset } from "./action-form";
import { btn, input, label } from "./ui";

export interface AccountOption {
  id: number;
  code: string;
  name: string;
  type: AccountType;
}

interface Line {
  key: number;
  accountId: string;
  debit: string;
  credit: string;
  memo: string;
}

export interface EntryFormInitial {
  date: string;
  description: string;
  reference: string;
  lines: Array<{ accountId: number; debit: string; credit: string; memo: string }>;
}

const TYPE_ORDER: AccountType[] = ["asset", "liability", "equity", "income", "expense"];
const TYPE_LABEL: Record<AccountType, string> = {
  asset: "Assets",
  liability: "Liabilities",
  equity: "Equity",
  income: "Income",
  expense: "Expenses",
};

let nextKey = 1;
const blankLine = (): Line => ({ key: nextKey++, accountId: "", debit: "", credit: "", memo: "" });

const isBlank = (l: Line) => !l.accountId && !l.debit.trim() && !l.credit.trim() && !l.memo.trim();
const amountOk = (s: string) => s.trim() === "" || isValidAmount(s);
const amountOf = (s: string) => (s.trim() && isValidAmount(s) ? money(normalizeAmountText(s)) : money(0));

/** Shows a stored amount without trailing zeros: "1500.2500" -> "1500.25". */
function editable(stored: string): string {
  const d = money(stored);
  return d.isZero() ? "" : d.toFixed(Math.max(2, d.decimalPlaces()));
}

export function JournalEntryForm({
  accounts,
  entryId = null,
  initial,
  defaultDate,
}: {
  accounts: AccountOption[];
  entryId?: number | null;
  initial?: EntryFormInitial;
  defaultDate: string;
}) {
  const formId = useId();
  const [state, action, pending] = useActionState(saveEntryAction.bind(null, entryId), null);
  const [date, setDate] = useState(initial?.date ?? defaultDate);
  const [description, setDescription] = useState(initial?.description ?? "");
  const [reference, setReference] = useState(initial?.reference ?? "");
  const [lines, setLines] = useState<Line[]>(() =>
    initial?.lines.length
      ? initial.lines.map((l) => ({
          key: nextKey++,
          accountId: String(l.accountId),
          debit: editable(l.debit),
          credit: editable(l.credit),
          memo: l.memo,
        }))
      : [blankLine(), blankLine()],
  );

  const grouped = useMemo(
    () => TYPE_ORDER.map((t) => ({ type: t, items: accounts.filter((a) => a.type === t) })).filter((g) => g.items.length),
    [accounts],
  );

  // Lines that will be submitted (fully blank rows are ignored), with their row index.
  const sent = lines.map((l, i) => ({ l, i })).filter(({ l }) => !isBlank(l));
  const totalDebit = sum(sent.map(({ l }) => amountOf(l.debit)));
  const totalCredit = sum(sent.map(({ l }) => amountOf(l.credit)));
  const difference = totalDebit.minus(totalCredit);

  const rowProblems = lines.map((l) => {
    if (isBlank(l)) return null;
    if (!amountOk(l.debit) || !amountOk(l.credit)) return "Invalid amount";
    if (!l.accountId) return "Choose an account";
    const d = amountOf(l.debit);
    const c = amountOf(l.credit);
    if (d.gt(0) && c.gt(0)) return "Debit or credit, not both";
    if (d.isZero() && c.isZero()) return "Enter an amount";
    return null;
  });
  const serverLineErrors: Record<number, string> = {};
  for (const [k, msg] of Object.entries(state?.lineErrors ?? {})) {
    const row = sent[Number(k)];
    if (row) serverLineErrors[row.i] = msg;
  }

  const headerOk = date !== "" && description.trim() !== "";
  const linesOk = sent.length > 0 && rowProblems.every((p) => p === null);
  const balanced = sent.length >= 2 && difference.isZero() && totalDebit.gt(0);
  const canSaveDraft = headerOk && linesOk;
  const canPost = canSaveDraft && balanced;

  const payload = JSON.stringify({
    date,
    description,
    reference,
    lines: sent.map(({ l }) => ({
      accountId: Number(l.accountId),
      debit: l.debit,
      credit: l.credit,
      memo: l.memo,
    })),
  });

  function update(key: number, patch: Partial<Line>) {
    setLines((ls) =>
      ls.map((l) => {
        if (l.key !== key) return l;
        const next = { ...l, ...patch };
        // Typing on one side clears the other: a line is a debit or a credit.
        if (patch.debit !== undefined && patch.debit.trim() !== "") next.credit = "";
        if (patch.credit !== undefined && patch.credit.trim() !== "") next.debit = "";
        return next;
      }),
    );
  }

  /** Puts the amount that balances the entry on this line. */
  function fillDifference(key: number) {
    if (difference.isZero()) return;
    const line = lines.find((l) => l.key === key);
    if (!line) return;
    const current = amountOf(line.debit).minus(amountOf(line.credit));
    const target = current.minus(difference);
    if (target.gt(0)) update(key, { debit: target.toFixed(2), credit: "" });
    else if (target.lt(0)) update(key, { credit: target.neg().toFixed(2), debit: "" });
  }

  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-6">
      <input type="hidden" name="payload" value={payload} />
      <FormError state={state} />

      <div className="grid gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-6">
        <div className="sm:col-span-1">
          <label className={label} htmlFor={`${formId}-date`}>Date</label>
          <input
            id={`${formId}-date`}
            type="date"
            required
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={input}
          />
        </div>
        <div className="sm:col-span-4">
          <label className={label} htmlFor={`${formId}-desc`}>Description</label>
          <input
            id={`${formId}-desc`}
            required
            maxLength={500}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What happened?"
            className={input}
          />
        </div>
        <div className="sm:col-span-1">
          <label className={label} htmlFor={`${formId}-ref`}>Reference</label>
          <input
            id={`${formId}-ref`}
            maxLength={100}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="Optional"
            className={input}
          />
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[720px]">
          <thead className="bg-slate-50">
            <tr className="text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <th className="w-[38%] px-3 py-2">Account</th>
              <th className="px-3 py-2">Memo</th>
              <th className="w-36 px-3 py-2 text-right">Debit</th>
              <th className="w-36 px-3 py-2 text-right">Credit</th>
              <th className="w-10 px-2 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l, i) => {
              const problem = serverLineErrors[i] ?? (state?.error ? rowProblems[i] : null);
              return (
                <tr key={l.key} className="align-top">
                  <td className="px-3 py-2">
                    <select
                      aria-label={`Line ${i + 1} account`}
                      value={l.accountId}
                      onChange={(e) => update(l.key, { accountId: e.target.value })}
                      className={input}
                    >
                      <option value="">Select account…</option>
                      {grouped.map((g) => (
                        <optgroup key={g.type} label={TYPE_LABEL[g.type]}>
                          {g.items.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.code} · {a.name}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    {problem && <p className="mt-1 text-xs text-red-700">{problem}</p>}
                  </td>
                  <td className="px-3 py-2">
                    <input
                      aria-label={`Line ${i + 1} memo`}
                      value={l.memo}
                      maxLength={500}
                      onChange={(e) => update(l.key, { memo: e.target.value })}
                      className={input}
                    />
                  </td>
                  {(["debit", "credit"] as const).map((side) => (
                    <td key={side} className="px-3 py-2">
                      <input
                        aria-label={`Line ${i + 1} ${side}`}
                        inputMode="decimal"
                        autoComplete="off"
                        value={l[side]}
                        onChange={(e) => update(l.key, { [side]: e.target.value })}
                        onDoubleClick={() => fillDifference(l.key)}
                        title="Double-click to fill the amount that balances the entry"
                        placeholder="0.00"
                        className={`${input} text-right tabular-nums ${
                          amountOk(l[side]) ? "" : "border-red-400 focus:border-red-500 focus:ring-red-500"
                        }`}
                      />
                    </td>
                  ))}
                  <td className="px-2 py-2 text-center">
                    <button
                      type="button"
                      onClick={() => setLines((ls) => (ls.length > 2 ? ls.filter((x) => x.key !== l.key) : ls))}
                      disabled={lines.length <= 2}
                      className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-red-600 disabled:invisible"
                      aria-label={`Remove line ${i + 1}`}
                    >
                      ✕
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot className="border-t-2 border-slate-200 bg-slate-50">
            <tr>
              <td className="px-3 py-2" colSpan={2}>
                <button type="button" onClick={() => setLines((ls) => [...ls, blankLine()])} className={btn.ghost}>
                  + Add line
                </button>
              </td>
              <td className="px-3 py-2 text-right text-sm font-semibold tabular-nums">{formatMoney(totalDebit)}</td>
              <td className="px-3 py-2 text-right text-sm font-semibold tabular-nums">{formatMoney(totalCredit)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="text-sm">
          {balanced ? (
            <span className="font-medium text-emerald-700">✓ Balanced</span>
          ) : difference.isZero() ? (
            <span className="text-slate-500">Enter at least two lines.</span>
          ) : (
            <span className="font-medium text-amber-700">
              Out of balance by {formatMoney(difference.abs())} ({difference.gt(0) ? "more debits" : "more credits"}).
              <span className="ml-1 font-normal text-slate-500">Double-click an amount cell to fill the difference.</span>
            </span>
          )}
        </div>
        <div className="flex gap-2">
          <button type="submit" name="intent" value="draft" disabled={!canSaveDraft || pending} className={btn.secondary}>
            Save draft
          </button>
          <button
            type="submit"
            name="intent"
            value="post"
            disabled={!canPost || pending}
            className={btn.primary}
            title={canPost ? "Post to the ledger. Posted entries cannot be edited." : "Debits must equal credits to post"}
          >
            {pending ? "Saving…" : "Post entry"}
          </button>
        </div>
      </div>
    </form>
  );
}
