"use client";

import { useActionState, useState } from "react";
import { recordRefundAction } from "@/app/actions/credits";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { formatMoney, money } from "@/lib/money";
import { FormError, submitWithoutReset } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

type AccountOption = { id: number; code: string; name: string };

const METHODS = [
  ["bank_transfer", "Bank transfer"],
  ["cash", "Cash"],
  ["card", "Card"],
  ["cheque", "Cheque"],
  ["other", "Other"],
] as const;

/** Pay unused credit back to the customer from a cash or bank account. */
export function RefundForm({
  source,
  accounts,
  defaultAccountId,
  defaultDate,
}: {
  source: { key: string; label: string; date: string; unused: string };
  accounts: AccountOption[];
  defaultAccountId: number | null;
  defaultDate: string;
}) {
  const [state, action, pending] = useActionState(recordRefundAction, null);
  const [date, setDate] = useState(defaultDate);
  const [account, setAccount] = useState(defaultAccountId ? String(defaultAccountId) : "");
  const [method, setMethod] = useState("bank_transfer");
  const [amount, setAmount] = useState(money(source.unused).toFixed(2));
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");

  const amt = parseQuantityLike(amount);
  const bad = amount.trim() !== "" && (!amt || amt.decimalPlaces() > 2 || amt.lte(0));
  const over = !bad && amt !== null && amt.gt(source.unused);
  const early = date !== "" && date < source.date;
  const canPost = date !== "" && !early && account !== "" && amt !== null && !bad && !over;

  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-6">
      <input type="hidden" name="source" value={source.key} />
      <FormError state={state} />
      <div className="grid gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-6">
        <div className="sm:col-span-2">
          <label className={label} htmlFor="refund-amount">Amount refunded</label>
          <input
            id="refund-amount"
            name="amount"
            inputMode="decimal"
            autoComplete="off"
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className={`${input} text-right tabular-nums ${bad || over ? "border-red-400" : ""}`}
          />
          <p className={`mt-1 text-xs ${over ? "text-red-700" : "text-slate-500"}`}>
            {over ? `Only ${formatMoney(source.unused)} is unused` : `${formatMoney(source.unused)} unused on ${source.label}`}
          </p>
        </div>
        <div className="sm:col-span-2">
          <label className={label} htmlFor="refund-date">Date paid</label>
          <input
            id="refund-date"
            name="refundDate"
            type="date"
            required
            min={source.date}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={`${input} ${early ? "border-red-400" : ""}`}
          />
          {early && <p className="mt-1 text-xs text-red-700">Before {source.label} was recorded</p>}
        </div>
        <div className="sm:col-span-2">
          <label className={label} htmlFor="refund-method">Method</label>
          <select id="refund-method" name="method" value={method} onChange={(e) => setMethod(e.target.value)} className={input}>
            {METHODS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-3">
          <label className={label} htmlFor="refund-account">Paid from</label>
          <select
            id="refund-account"
            name="paidFromAccountId"
            required
            value={account}
            onChange={(e) => setAccount(e.target.value)}
            className={input}
          >
            <option value="">Select account…</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} · {a.name}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-3">
          <label className={label} htmlFor="refund-ref">Reference</label>
          <input
            id="refund-ref"
            name="reference"
            maxLength={100}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="Bank reference or cheque number (optional)"
            className={input}
          />
        </div>
        <div className="sm:col-span-6">
          <label className={label} htmlFor="refund-notes">Notes</label>
          <textarea
            id="refund-notes"
            name="notes"
            rows={2}
            maxLength={2000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional"
            className={input}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-2xl text-sm text-slate-500">
          Recording it posts Dr Accounts Receivable / Cr the account it is paid from. Refunds cannot be edited; void one
          to correct it.
        </p>
        <button type="submit" disabled={!canPost || pending} className={btn.primary}>
          {pending ? "Recording…" : `Record refund${amt && !bad ? ` of ${formatMoney(amt)}` : ""}`}
        </button>
      </div>
    </form>
  );
}
