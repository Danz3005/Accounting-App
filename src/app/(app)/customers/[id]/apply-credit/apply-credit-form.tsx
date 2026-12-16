"use client";

import { useActionState, useState } from "react";
import { applyCreditAction } from "@/app/actions/credits";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { inCurrency, money } from "@/lib/money";
import { FormError, submitWithoutReset } from "@/components/action-form";
import { btn, input, label, td, tdRight, th, thRight, BoxTitle } from "@/components/ui";

export interface CreditOption {
  key: string;
  label: string;
  /** ISO date, for comparing; dateLabel is what is shown. */
  date: string;
  dateLabel: string;
  unused: string;
}

export interface OpenInvoiceRow {
  id: number;
  label: string;
  issueDate: string;
  issueLabel: string;
  dueDate: string;
  balance: string;
}

const cents = (s: string) => money(s).toFixed(2);
const later = (a: string, b: string) => (a > b ? a : b);

/** Use a payment's or credit note's unused credit on the customer's open invoices. */
export function ApplyCreditForm({
  customerId,
  credits,
  initialSource,
  invoices,
  today,
  currency = null,
}: {
  customerId: number;
  credits: CreditOption[];
  initialSource: string;
  invoices: OpenInvoiceRow[];
  today: string;
  /** The customer's currency (null = base): credit and invoices are both in it. */
  currency?: string | null;
}) {
  const formatMoney = (v: Parameters<typeof inCurrency>[0]) => inCurrency(v, currency);
  const [state, action, pending] = useActionState(applyCreditAction.bind(null, customerId), null);
  const [sourceKey, setSourceKey] = useState(initialSource);
  const source = credits.find((c) => c.key === sourceKey) ?? credits[0];
  const [date, setDate] = useState(later(today, source.date));
  const [applied, setApplied] = useState<Record<number, string>>({});

  const rows = invoices.map((inv) => {
    const text = (applied[inv.id] ?? "").trim();
    const amt = text ? parseQuantityLike(text) : null;
    const bad = text !== "" && (!amt || amt.decimalPlaces() > 2 || amt.lt(0));
    const over = !bad && amt !== null && amt.gt(inv.balance);
    const early = text !== "" && date !== "" && date < inv.issueDate;
    return { inv, text, amt, bad, over, early };
  });
  const total = rows.reduce((s, r) => (r.amt && !r.bad ? s.plus(r.amt) : s), money(0));
  const overCredit = total.gt(source.unused);
  const dateEarly = date !== "" && date < source.date;
  const canApply = date !== "" && !dateEarly && total.gt(0) && !overCredit && !rows.some((r) => r.bad || r.over || r.early);

  const sent = rows.filter((r) => r.text !== "");
  const payload = JSON.stringify({ date, allocations: sent.map((r) => ({ invoiceId: r.inv.id, amount: r.text })) });
  const serverErrors: Record<number, string> = {};
  for (const [k, msg] of Object.entries(state?.lineErrors ?? {})) {
    const r = sent[Number(k)];
    if (r) serverErrors[r.inv.id] = msg;
  }

  /** Oldest invoices first, until the credit runs out. */
  function spread() {
    let left = money(source.unused);
    const next: Record<number, string> = {};
    for (const inv of invoices) {
      if (left.lte(0)) break;
      const use = left.lt(inv.balance) ? left : money(inv.balance);
      next[inv.id] = use.toFixed(2);
      left = left.minus(use);
    }
    setApplied(next);
  }

  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-6">
      <input type="hidden" name="payload" value={payload} />
      <input type="hidden" name="source" value={source.key} />
      <FormError state={state} />

      <section>
        <BoxTitle>Credit to apply</BoxTitle>
        <div className="grid grid-cols-1 gap-4 rounded-[10px] border border-slate-300 bg-white p-4 sm:grid-cols-6">
          <div className="sm:col-span-4">
            <label className={label} htmlFor="credit-source">Credit to use</label>
            <select
              id="credit-source"
              value={source.key}
              onChange={(e) => {
                const next = credits.find((c) => c.key === e.target.value);
                setSourceKey(e.target.value);
                if (next && date < next.date) setDate(later(today, next.date));
              }}
              className={input}
            >
              {credits.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label} · {c.dateLabel} · {formatMoney(c.unused)} unused
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor="credit-date">Applied on</label>
            <input
              id="credit-date"
              type="date"
              required
              min={source.date}
              value={date}
              onChange={(e) => setDate(e.target.value)}
              aria-invalid={dateEarly || undefined}
              aria-describedby={dateEarly ? "credit-date-error" : undefined}
              className={input}
            />
            {dateEarly && <p id="credit-date-error" className="mt-1 text-xs text-red-700">Before {source.label} was recorded</p>}
          </div>
        </div>
      </section>

      <div className="overflow-x-auto rounded-[10px] border border-slate-300 bg-white">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <h2 className="text-sm font-semibold">Open invoices</h2>
          <button type="button" className={btn.ghost} onClick={spread}>
            Oldest first
          </button>
        </div>
        <table className="w-full min-w-[560px]">
          <thead className="border-b border-slate-200">
            <tr>
              <th className={th}>Invoice</th>
              <th className={th}>Issued</th>
              <th className={th}>Due</th>
              <th className={thRight}>Balance</th>
              <th className={`${thRight} w-44`}>Credit to apply</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {rows.map(({ inv, bad, over, early }) => {
              const err =
                serverErrors[inv.id] ??
                (over ? `Only ${formatMoney(inv.balance)} is due` : early ? "The date is before this invoice was issued" : null);
              return (
                <tr key={inv.id} className="align-top">
                  <td className={td}>{inv.label}</td>
                  <td className={`${td} whitespace-nowrap text-neutral-500`}>{inv.issueLabel}</td>
                  <td className={`${td} whitespace-nowrap text-neutral-500`}>{inv.dueDate}</td>
                  <td className={`${tdRight} tabular-nums`}>
                    <button
                      type="button"
                      className="underline decoration-dotted hover:text-neutral-900"
                      title="Settle in full"
                      onClick={() => setApplied((a) => ({ ...a, [inv.id]: cents(inv.balance) }))}
                    >
                      {formatMoney(inv.balance)}
                    </button>
                  </td>
                  <td className="px-4 py-1.5">
                    <input
                      aria-label={`Credit for ${inv.label}`}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0.00"
                      value={applied[inv.id] ?? ""}
                      onChange={(e) => setApplied((a) => ({ ...a, [inv.id]: e.target.value }))}
                      aria-invalid={bad || !!err || undefined}
                      aria-describedby={err ? `credit-err-${inv.id}` : undefined}
                      className={`${input} text-right tabular-nums`}
                    />
                    {err && <p id={`credit-err-${inv.id}`} className="mt-1 text-right text-xs text-red-700">{err}</p>}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot className="border-t border-neutral-200">
            <tr>
              <td colSpan={4} className={`${tdRight} font-semibold`}>
                Applied
              </td>
              <td className={`${tdRight} text-base font-semibold tabular-nums ${overCredit ? "text-red-700" : ""}`}>
                {formatMoney(total)}
              </td>
            </tr>
            <tr>
              <td colSpan={4} className={`${tdRight} text-neutral-500`}>
                Credit left on {source.label}
              </td>
              <td className={`${tdRight} tabular-nums ${overCredit ? "text-red-700" : "text-neutral-500"}`}>
                {formatMoney(money(source.unused).minus(total))}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-2xl text-sm text-neutral-500">
          {currency
            ? `The credit and the invoices are both in Accounts Receivable, in ${currency}. Only a difference between the rate the credit was booked at and the invoices' rates is posted, as an exchange gain or loss on the date applied.`
            : "Applying credit posts nothing to the ledger: the credit and the invoices are both in Accounts Receivable. It only records which invoices the credit settled, and from what date."}
        </p>
        <button type="submit" disabled={!canApply || pending} className={btn.primary}>
          {pending ? "Applying…" : `Apply ${total.gt(0) ? formatMoney(total) : "credit"}`}
        </button>
      </div>
    </form>
  );
}
