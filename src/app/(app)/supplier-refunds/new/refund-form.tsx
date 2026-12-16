"use client";

import { useActionState, useState } from "react";
import { recordSupplierRefundAction } from "@/app/actions/supplier-credits";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { inCurrency, money } from "@/lib/money";
import { FormError, submitWithoutReset } from "@/components/action-form";
import { BankSideFields, bankSideOk, type FxData } from "@/components/rate-field";
import { btn, input, label, BoxTitle } from "@/components/ui";

/** `currency`: null or absent = a base-currency account. */
type AccountOption = { id: number; code: string; name: string; currency?: string | null };

const METHODS = [
  ["bank_transfer", "Bank transfer"],
  ["cash", "Cash"],
  ["card", "Card"],
  ["cheque", "Cheque"],
  ["other", "Other"],
] as const;

/** Money a supplier paid back out of unused credit, into a cash or bank account. */
export function SupplierRefundForm({
  source,
  accounts,
  defaultAccountId,
  defaultDate,
  fx,
}: {
  /** `currency`: the supplier's currency the credit is in (null = base). */
  source: { key: string; label: string; date: string; unused: string; currency?: string | null };
  accounts: AccountOption[];
  defaultAccountId: number | null;
  defaultDate: string;
  /** Given for companies that use a foreign currency. */
  fx?: FxData;
}) {
  const [state, action, pending] = useActionState(recordSupplierRefundAction, null);
  const [date, setDate] = useState(defaultDate);
  const currency = source.currency ?? null;
  // Credit is paid back into an account in the supplier's currency or the base currency.
  const allowedAccounts = accounts.filter((a) => !a.currency || a.currency === currency);
  const [account, setAccount] = useState(
    defaultAccountId && allowedAccounts.some((a) => a.id === defaultAccountId) ? String(defaultAccountId) : "",
  );
  const paidInto = allowedAccounts.find((a) => String(a.id) === account);
  const accountCurrency = paidInto ? (paidInto.currency ?? null) : undefined;
  const [rateText, setRateText] = useState("");
  const [baseText, setBaseText] = useState("");
  const cur = (v: Parameters<typeof inCurrency>[0]) => inCurrency(v, currency);
  const [method, setMethod] = useState("bank_transfer");
  const [amount, setAmount] = useState(money(source.unused).toFixed(2));
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");

  const amt = parseQuantityLike(amount);
  const bad = amount.trim() !== "" && (!amt || amt.decimalPlaces() > 2 || amt.lte(0));
  const over = !bad && amt !== null && amt.gt(source.unused);
  const early = date !== "" && date < source.date;
  const fxOk = bankSideOk(fx, currency, accountCurrency, date, rateText, baseText);
  const canPost = date !== "" && !early && account !== "" && amt !== null && !bad && !over && fxOk;

  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-6">
      <input type="hidden" name="source" value={source.key} />
      {currency && accountCurrency === currency && <input type="hidden" name="exchangeRate" value={rateText} />}
      {currency && accountCurrency === null && <input type="hidden" name="baseAmount" value={baseText} />}
      <FormError state={state} />
      <section>
        <BoxTitle>Refund details</BoxTitle>
        <div className="grid grid-cols-1 gap-4 rounded-[10px] border border-slate-300 bg-white p-4 sm:grid-cols-6">
          <div className="sm:col-span-2">
            <label className={label} htmlFor="refund-amount">Amount received{currency ? ` (${currency})` : ""}</label>
            <input
              id="refund-amount"
              name="amount"
              inputMode="decimal"
              autoComplete="off"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              aria-invalid={bad || over || undefined}
              aria-describedby="refund-amount-hint"
              className={`${input} text-right tabular-nums`}
            />
            <p id="refund-amount-hint" className={`mt-1 text-xs ${over ? "text-red-700" : "text-slate-500"}`}>
              {over ? `Only ${cur(source.unused)} is unused` : `${cur(source.unused)} unused on ${source.label}`}
            </p>
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor="refund-date">Date received</label>
            <input
              id="refund-date"
              name="refundDate"
              type="date"
              required
              min={source.date}
              value={date}
              onChange={(e) => setDate(e.target.value)}
              aria-invalid={early || undefined}
              aria-describedby={early ? "refund-date-error" : undefined}
              className={input}
            />
            {early && <p id="refund-date-error" className="mt-1 text-xs text-red-700">Before {source.label} was recorded</p>}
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
            <label className={label} htmlFor="refund-account">Paid into</label>
            <select
              id="refund-account"
              name="depositAccountId"
              required
              value={account}
              onChange={(e) => setAccount(e.target.value)}
              className={input}
            >
              <option value="">Select account…</option>
              {allowedAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} · {a.name}
                  {fx ? ` (${a.currency ?? fx.base})` : ""}
                </option>
              ))}
            </select>
            {currency && fx && (
              <p className="mt-1 text-xs text-slate-500">
                An account in {currency} or in {fx.base}.
              </p>
            )}
          </div>
          <BankSideFields
            id="refund-fx"
            className="sm:col-span-3"
            fx={fx}
            currency={currency}
            accountCurrency={accountCurrency}
            date={date}
            amount={amt && !bad ? amt : money(0)}
            rateText={rateText}
            onRate={setRateText}
            baseText={baseText}
            onBase={setBaseText}
            verb="arrived in"
          />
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
      </section>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-2xl text-sm text-neutral-500">
          Recording it posts Dr the account it is paid into / Cr Accounts Payable. Refunds cannot be edited; void one
          to correct it.
          {currency && " A difference to the rate the credit was booked at is posted as an exchange gain or loss."}
        </p>
        <button type="submit" disabled={!canPost || pending} className={btn.primary}>
          {pending ? "Recording…" : `Record refund${amt && !bad ? ` of ${cur(amt)}` : ""}`}
        </button>
      </div>
    </form>
  );
}
