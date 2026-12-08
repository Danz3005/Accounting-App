"use client";

import Link from "next/link";
import { useActionState, useId, useState } from "react";
import { recordBankMoneyAction } from "@/app/actions/banking";
import { FormError, submitWithoutReset } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";
import { formatMoney, isValidAmount, money, normalizeAmountText } from "@/lib/money";

export interface MoneyAccountOption {
  id: number;
  code: string;
  name: string;
  /** The account type, to group the choices. */
  group: string;
}

interface Line {
  key: number;
  accountId: string;
  amount: string;
  memo: string;
}

let nextKey = 1;
const blankLine = (): Line => ({ key: nextKey++, accountId: "", amount: "", memo: "" });
const isBlank = (l: Line) => l.accountId === "" && l.amount.trim() === "" && l.memo.trim() === "";
const parsed = (text: string) => {
  const t = normalizeAmountText(text);
  return t !== "" && isValidAmount(t) ? money(t) : null;
};

/** Spend money (out) or receive money (in) on a bank account: posts one journal entry. */
export function MoneyForm({
  bankAccountId,
  direction,
  accounts,
  currency,
  baseCurrency,
  defaultDate,
  maxLines,
}: {
  bankAccountId: number;
  direction: "out" | "in";
  accounts: MoneyAccountOption[];
  /** The bank account's currency when it is a foreign one. */
  currency: string | null;
  baseCurrency: string;
  defaultDate: string;
  maxLines: number;
}) {
  const formId = useId();
  const out = direction === "out";
  const [state, action, pending] = useActionState(recordBankMoneyAction.bind(null, bankAccountId, direction), null);
  const [date, setDate] = useState(defaultDate);
  const [description, setDescription] = useState("");
  const [reference, setReference] = useState("");
  const [lines, setLines] = useState<Line[]>(() => [blankLine()]);
  const update = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const sent = lines.filter((l) => !isBlank(l));
  // The server numbers its line errors by the lines sent, which leaves the blank ones out.
  const errorOf = (l: Line) => state?.lineErrors?.[sent.indexOf(l)];
  const total = sent.reduce((s, l) => s.plus(parsed(l.amount) ?? 0), money(0));
  const complete = sent.length > 0 && sent.every((l) => l.accountId !== "" && parsed(l.amount)?.gt(0));
  const canPost = date !== "" && description.trim() !== "" && complete;
  const groups = [...new Set(accounts.map((a) => a.group))];
  const code = currency ?? baseCurrency;

  const payload = JSON.stringify({
    date,
    description,
    reference,
    lines: sent.map((l) => ({ accountId: Number(l.accountId) || null, amount: l.amount, memo: l.memo })),
  });

  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-6">
      <input type="hidden" name="payload" value={payload} />
      <FormError state={state} />

      <div className="grid grid-cols-1 gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-6">
        <div className="sm:col-span-2">
          <label className={label} htmlFor={`${formId}-date`}>Date</label>
          <input id={`${formId}-date`} type="date" required value={date} onChange={(e) => setDate(e.target.value)} className={input} />
        </div>
        <div className="sm:col-span-4">
          <label className={label} htmlFor={`${formId}-ref`}>Reference</label>
          <input
            id={`${formId}-ref`}
            maxLength={100}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder={out ? "Receipt or cheque number (optional)" : "Deposit slip or transfer reference (optional)"}
            className={input}
          />
        </div>
        <div className="sm:col-span-6">
          <label className={label} htmlFor={`${formId}-desc`}>Description</label>
          <input
            id={`${formId}-desc`}
            required
            maxLength={500}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={out ? "Who was paid and what for" : "Who paid and what for"}
            className={input}
          />
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[640px]">
          <thead className="bg-slate-50">
            <tr className="text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <th className="px-3 py-2">{out ? "Spent on" : "Received for"}</th>
              <th className="px-3 py-2">Note</th>
              <th className="w-40 px-3 py-2 text-right">Amount {code}</th>
              <th className="w-10 px-2 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l, i) => {
              const amount = parsed(l.amount);
              const bad = l.amount.trim() !== "" && !amount?.gt(0);
              const error = errorOf(l);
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
                      {groups.map((g) => (
                        <optgroup key={g} label={g}>
                          {accounts
                            .filter((a) => a.group === g)
                            .map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.code} · {a.name}
                              </option>
                            ))}
                        </optgroup>
                      ))}
                    </select>
                    {error && <p className="mt-1 text-xs text-red-700">{error}</p>}
                  </td>
                  <td className="px-3 py-2">
                    <input
                      aria-label={`Line ${i + 1} note`}
                      maxLength={500}
                      value={l.memo}
                      onChange={(e) => update(l.key, { memo: e.target.value })}
                      placeholder="Optional"
                      className={input}
                    />
                  </td>
                  <td className="px-3 py-2">
                    <input
                      aria-label={`Line ${i + 1} amount`}
                      inputMode="decimal"
                      autoComplete="off"
                      value={l.amount}
                      placeholder="0.00"
                      onChange={(e) => update(l.key, { amount: e.target.value })}
                      className={`${input} text-right tabular-nums ${bad ? "border-red-400" : ""}`}
                    />
                  </td>
                  <td className="px-2 py-2 pt-3 text-center">
                    {lines.length > 1 && (
                      <button
                        type="button"
                        aria-label={`Remove line ${i + 1}`}
                        onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                        className="text-slate-400 hover:text-red-700"
                      >
                        ×
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t border-slate-200 bg-slate-50 text-sm font-semibold text-slate-900">
              <td className="px-3 py-2" colSpan={2}>
                <button
                  type="button"
                  disabled={lines.length >= maxLines}
                  onClick={() => setLines((ls) => [...ls, blankLine()])}
                  className="font-medium text-slate-600 hover:text-slate-900 disabled:text-slate-300"
                >
                  + Add line
                </button>
                <span className="float-right">{out ? "Total spent" : "Total received"}</span>
              </td>
              <td className="px-3 py-2 text-right tabular-nums">
                {code} {formatMoney(total)}
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-2xl text-sm text-slate-500">
          {out
            ? "Posts one journal entry: the accounts above are debited and this bank account is credited."
            : "Posts one journal entry: this bank account is debited and the accounts above are credited."}{" "}
          {currency && `Amounts are in ${currency} and are booked in ${baseCurrency} at the exchange rate table's rate on the date. `}
          No tax is recorded here: enter a purchase with tax to reclaim as a bill. To correct a mistake, reverse the entry.
        </p>
        <div className="flex items-center gap-2">
          <Link href={`/banking/${bankAccountId}`} className={btn.ghost}>
            Cancel
          </Link>
          <button type="submit" disabled={!canPost || pending} className={btn.primary}>
            {pending ? "Posting…" : out ? "Spend money" : "Receive money"}
          </button>
        </div>
      </div>
    </form>
  );
}
