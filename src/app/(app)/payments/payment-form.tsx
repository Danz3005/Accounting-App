"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";
import { recordPaymentAction } from "@/app/actions/invoicing";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { formatMoney, inCurrency, money } from "@/lib/money";
import { FormError, submitWithoutReset } from "@/components/action-form";
import { BankSideFields, bankSideOk, type FxData } from "@/components/rate-field";
import { btn, input, label, td, tdRight, th, thRight, BoxTitle } from "@/components/ui";
import { FormButtons, ModalCancel, ModalFromField } from "@/components/route-modal";

export interface OpenInvoice {
  id: number;
  label: string;
  issueDate: string;
  dueDate: string;
  total: string;
  balance: string;
}

type Option = { id: number; name: string };
/** `currency`: null or absent = a base-currency account. */
type AccountOption = { id: number; code: string; name: string; currency?: string | null };

const METHODS = [
  ["bank_transfer", "Bank transfer"],
  ["cash", "Cash"],
  ["card", "Card"],
  ["cheque", "Cheque"],
  ["other", "Other"],
] as const;

const cents = (s: string) => money(s).toFixed(2);

/** Record money received: choose the customer, then how much goes to each open invoice. */
export function PaymentForm({
  customers,
  customerId,
  invoices,
  depositAccounts,
  defaultDepositAccountId,
  preselectInvoiceId,
  defaultDate,
  existingCredit = "0",
  currency = null,
  fx,
}: {
  customers: Option[];
  customerId: number | null;
  invoices: OpenInvoice[];
  depositAccounts: AccountOption[];
  defaultDepositAccountId: number | null;
  preselectInvoiceId: number | null;
  defaultDate: string;
  /** The customer's unused credit already on file. */
  existingCredit?: string;
  /** The chosen customer's currency (null = base): invoices and the payment are in it. */
  currency?: string | null;
  /** Given for companies that use a foreign currency. */
  fx?: FxData;
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState(recordPaymentAction, null);
  const [date, setDate] = useState(defaultDate);
  // A payment goes into an account in the customer's currency or the base currency.
  const allowedAccounts = depositAccounts.filter((a) => !a.currency || a.currency === currency);
  const [deposit, setDeposit] = useState(
    defaultDepositAccountId && allowedAccounts.some((a) => a.id === defaultDepositAccountId) ? String(defaultDepositAccountId) : "",
  );
  const depositAccount = allowedAccounts.find((a) => String(a.id) === deposit);
  const accountCurrency = depositAccount ? (depositAccount.currency ?? null) : undefined;
  const [rateText, setRateText] = useState("");
  const [baseText, setBaseText] = useState("");
  const [method, setMethod] = useState("bank_transfer");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  // Blank means "the total applied"; more than that is kept as customer credit.
  const [received, setReceived] = useState("");
  const [applied, setApplied] = useState<Record<number, string>>(() => {
    const pre = invoices.find((i) => i.id === preselectInvoiceId);
    return pre ? { [pre.id]: cents(pre.balance) } : {};
  });

  const rows = invoices.map((inv) => {
    const text = (applied[inv.id] ?? "").trim();
    const amt = text ? parseQuantityLike(text) : null;
    const bad = text !== "" && (!amt || amt.decimalPlaces() > 2);
    const over = !bad && amt !== null && amt.gt(inv.balance);
    return { inv, text, amt, bad, over };
  });
  const total = rows.reduce((s, r) => (r.amt && !r.bad ? s.plus(r.amt) : s), money(0));
  const receivedText = received.trim();
  const receivedAmt = receivedText ? parseQuantityLike(receivedText) : total;
  const receivedBad = receivedAmt === null || receivedAmt.decimalPlaces() > 2 || receivedAmt.lt(0);
  const amount = receivedBad ? money(0) : receivedAmt;
  const leftOver = amount.minus(total);
  const overApplied = !receivedBad && leftOver.lt(0);
  const problems = rows.some((r) => r.bad || r.over) || receivedBad || overApplied;
  const fxOk = bankSideOk(fx, currency, accountCurrency, date, rateText, baseText);
  const canPost = customerId !== null && deposit !== "" && date !== "" && amount.gt(0) && !problems && fxOk;
  const cur = (v: Parameters<typeof inCurrency>[0]) => inCurrency(v, currency);
  const totalOwed = invoices.reduce((s, i) => s.plus(i.balance), money(0));

  const sent = rows.filter((r) => r.text !== "");
  const payload = JSON.stringify({
    customerId,
    paymentDate: date,
    depositAccountId: Number(deposit) || null,
    method,
    reference,
    notes,
    amount: amount.toFixed(2),
    exchangeRate: currency && accountCurrency === currency ? rateText : null,
    baseAmount: currency && accountCurrency === null ? baseText : null,
    allocations: sent.map((r) => ({ invoiceId: r.inv.id, amount: r.text })),
  });
  const serverErrors: Record<number, string> = {};
  for (const [k, msg] of Object.entries(state?.lineErrors ?? {})) {
    const r = sent[Number(k)];
    if (r) serverErrors[r.inv.id] = msg;
  }

  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-6">
      <ModalFromField />
      <input type="hidden" name="payload" value={payload} />
      <FormError state={state} />

      <section>
        <BoxTitle>Payment details</BoxTitle>
        <div className="grid grid-cols-1 gap-4 rounded-[10px] border border-slate-300 bg-white p-4 sm:grid-cols-6">
          <div className="sm:col-span-3">
            <label className={label} htmlFor="pay-customer">Customer</label>
            <select
              id="pay-customer"
              value={customerId ?? ""}
              onChange={(e) => {
                const query = new URLSearchParams({
                  ...(e.target.value ? { customer: e.target.value } : {}),
                }).toString();
                router.replace(`/payments/new${query ? `?${query}` : ""}`);
              }}
              className={input}
            >
              <option value="">Select customer…</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-3">
            <label className={label} htmlFor="pay-ref">Reference</label>
            <input
              id="pay-ref"
              maxLength={100}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="Bank reference or cheque number (optional)"
              className={input}
            />
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor="pay-amount">Amount received{currency ? ` (${currency})` : ""}</label>
            <input
              id="pay-amount"
              inputMode="decimal"
              autoComplete="off"
              value={received}
              onChange={(e) => setReceived(e.target.value)}
              placeholder={total.gt(0) ? `${total.toFixed(2)} (the total applied)` : "0.00"}
              aria-invalid={receivedBad || overApplied || undefined}
              aria-describedby={overApplied || leftOver.gt(0) ? "pay-amount-hint" : undefined}
              className={`${input} text-right tabular-nums`}
            />
            {overApplied ? (
              <p id="pay-amount-hint" className="mt-1 text-xs text-red-700">You applied {cur(total)}, more than was received</p>
            ) : (
              leftOver.gt(0) && (
                <p id="pay-amount-hint" className="mt-1 text-xs text-slate-600">
                  {cur(leftOver)} is left as customer credit, to apply later or refund.
                </p>
              )
            )}
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor="pay-date">Date received</label>
            <input id="pay-date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} className={input} />
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor="pay-deposit">Deposited to</label>
            <select id="pay-deposit" required value={deposit} onChange={(e) => setDeposit(e.target.value)} className={input}>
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
          <div className="sm:col-span-2">
            <label className={label} htmlFor="pay-method">Method</label>
            <select id="pay-method" value={method} onChange={(e) => setMethod(e.target.value)} className={input}>
              {METHODS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </div>
          <BankSideFields
            id="pay-fx"
            className="sm:col-span-2"
            fx={fx}
            currency={currency}
            accountCurrency={accountCurrency}
            date={date}
            amount={amount}
            rateText={rateText}
            onRate={setRateText}
            baseText={baseText}
            onBase={setBaseText}
            verb="arrived in"
          />
        </div>
      </section>

      {customerId !== null && money(existingCredit).gt(0) && (
        <div className="rounded-md border border-navy-200 bg-navy-50 px-4 py-3 text-sm text-navy-900">
          This customer already has {cur(existingCredit)} of unused credit.{" "}
          <Link href={`/customers/${customerId}/apply-credit`} className="font-medium underline">
            Apply it to invoices
          </Link>{" "}
          instead of recording new money.
        </div>
      )}

      {customerId !== null && (
        <div className="overflow-x-auto rounded-[10px] border border-slate-300 bg-white">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
            <h2 className="text-sm font-semibold">Open invoices</h2>
            {invoices.length > 0 && (
              <button
                type="button"
                className={btn.ghost}
                onClick={() => setApplied(Object.fromEntries(invoices.map((i) => [i.id, cents(i.balance)])))}
              >
                Pay all ({cur(totalOwed)})
              </button>
            )}
          </div>
          {invoices.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-neutral-500">
              This customer has no unpaid invoices. Enter the amount received to keep it as a deposit (customer
              credit).
            </p>
          ) : (
            <table className="w-full min-w-[640px]">
              <thead className="border-b border-slate-200">
                <tr>
                  <th className={th}>Invoice</th>
                  <th className={th}>Due</th>
                  <th className={thRight}>Total{currency ? ` (${currency})` : ""}</th>
                  <th className={thRight}>Balance</th>
                  <th className={`${thRight} w-44`}>Payment</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {rows.map(({ inv, bad, over }) => {
                  const err = serverErrors[inv.id] ?? (over ? `Only ${cur(inv.balance)} is due` : null);
                  return (
                    <tr key={inv.id} className="align-top">
                      <td className={td}>{inv.label}</td>
                      <td className={`${td} whitespace-nowrap text-neutral-500`}>{inv.dueDate}</td>
                      <td className={`${tdRight} tabular-nums`}>{formatMoney(inv.total)}</td>
                      <td className={`${tdRight} tabular-nums`}>
                        <button
                          type="button"
                          className="underline decoration-dotted hover:text-neutral-900"
                          title="Pay in full"
                          onClick={() => setApplied((a) => ({ ...a, [inv.id]: cents(inv.balance) }))}
                        >
                          {formatMoney(inv.balance)}
                        </button>
                      </td>
                      <td className="px-4 py-1.5">
                        <input
                          aria-label={`Payment for ${inv.label}`}
                          inputMode="decimal"
                          autoComplete="off"
                          placeholder="0.00"
                          value={applied[inv.id] ?? ""}
                          onChange={(e) => setApplied((a) => ({ ...a, [inv.id]: e.target.value }))}
                          aria-invalid={bad || !!err || undefined}
                          aria-describedby={err ? `pay-err-${inv.id}` : undefined}
                          className={`${input} text-right tabular-nums`}
                        />
                        {err && <p id={`pay-err-${inv.id}`} className="mt-1 text-right text-xs text-red-700">{err}</p>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="border-t border-neutral-200">
                <tr>
                  <td colSpan={4} className={`${tdRight} font-semibold`}>
                    Applied to invoices
                  </td>
                  <td className={`${tdRight} text-base font-semibold tabular-nums`}>{formatMoney(total)}</td>
                </tr>
              </tfoot>
            </table>
          )}
        </div>
      )}

      <div>
        <label className={label} htmlFor="pay-notes">Notes</label>
        <textarea
          id="pay-notes"
          rows={2}
          maxLength={2000}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Optional"
          className={input}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-2xl text-sm text-neutral-500">
          Recording it posts Dr the deposit account / Cr Accounts Receivable. Anything not applied to invoices stays as
          customer credit. Payments cannot be edited; void one to correct it.
          {currency && " A difference between this payment's rate and the invoices' rates is posted as an exchange gain or loss."}
        </p>
        <FormButtons>
          <ModalCancel className={btn.secondary} />
          <button type="submit" disabled={!canPost || pending} className={btn.primary}>
            {pending ? "Recording…" : `Record payment${amount.gt(0) ? ` of ${cur(amount)}` : ""}`}
          </button>
        </FormButtons>
      </div>
    </form>
  );
}
