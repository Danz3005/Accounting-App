"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";
import { recordSupplierPaymentAction } from "@/app/actions/purchasing";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { formatMoney, inCurrency, money } from "@/lib/money";
import { FormError, submitWithoutReset } from "@/components/action-form";
import { BankSideFields, bankSideOk, type FxData } from "@/components/rate-field";
import { btn, input, label, td, tdRight, th, thRight, BoxTitle } from "@/components/ui";
import { FormButtons, ModalCancel, ModalFromField } from "@/components/route-modal";

export interface OpenBill {
  id: number;
  label: string;
  supplierReference: string | null;
  billDate: string;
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

/** Pay a supplier: choose the supplier, then how much goes to each unpaid bill. */
export function SupplierPaymentForm({
  suppliers,
  supplierId,
  bills,
  paidFromAccounts,
  defaultPaidFromAccountId,
  preselectBillId,
  existingCredit = "0",
  defaultDate,
  currency = null,
  fx,
}: {
  suppliers: Option[];
  supplierId: number | null;
  bills: OpenBill[];
  paidFromAccounts: AccountOption[];
  defaultPaidFromAccountId: number | null;
  preselectBillId: number | null;
  /** The supplier's unused credit already on file. */
  existingCredit?: string;
  defaultDate: string;
  /** The chosen supplier's currency (null = base): bills and the payment are in it. */
  currency?: string | null;
  /** Given for companies that use a foreign currency. */
  fx?: FxData;
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState(recordSupplierPaymentAction, null);
  const [date, setDate] = useState(defaultDate);
  // A supplier is paid from an account in their currency or the base currency.
  const allowedAccounts = paidFromAccounts.filter((a) => !a.currency || a.currency === currency);
  const [deposit, setDeposit] = useState(
    defaultPaidFromAccountId && allowedAccounts.some((a) => a.id === defaultPaidFromAccountId) ? String(defaultPaidFromAccountId) : "",
  );
  const paidFrom = allowedAccounts.find((a) => String(a.id) === deposit);
  const accountCurrency = paidFrom ? (paidFrom.currency ?? null) : undefined;
  const [rateText, setRateText] = useState("");
  const [baseText, setBaseText] = useState("");
  const [method, setMethod] = useState("bank_transfer");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  // Blank means "the total applied"; more than that is kept as supplier credit.
  const [paid, setPaid] = useState("");
  const [applied, setApplied] = useState<Record<number, string>>(() => {
    const pre = bills.find((i) => i.id === preselectBillId);
    return pre ? { [pre.id]: cents(pre.balance) } : {};
  });

  const rows = bills.map((inv) => {
    const text = (applied[inv.id] ?? "").trim();
    const amt = text ? parseQuantityLike(text) : null;
    const bad = text !== "" && (!amt || amt.decimalPlaces() > 2);
    const over = !bad && amt !== null && amt.gt(inv.balance);
    return { inv, text, amt, bad, over };
  });
  const total = rows.reduce((s, r) => (r.amt && !r.bad ? s.plus(r.amt) : s), money(0));
  const paidText = paid.trim();
  const paidAmt = paidText ? parseQuantityLike(paidText) : total;
  const paidBad = paidAmt === null || paidAmt.decimalPlaces() > 2 || paidAmt.lt(0);
  const amount = paidBad ? money(0) : paidAmt;
  const leftOver = amount.minus(total);
  const overApplied = !paidBad && leftOver.lt(0);
  const problems = rows.some((r) => r.bad || r.over) || paidBad || overApplied;
  const fxOk = bankSideOk(fx, currency, accountCurrency, date, rateText, baseText);
  const canPost = supplierId !== null && deposit !== "" && date !== "" && amount.gt(0) && !problems && fxOk;
  const cur = (v: Parameters<typeof inCurrency>[0]) => inCurrency(v, currency);
  const totalOwed = bills.reduce((s, i) => s.plus(i.balance), money(0));

  const sent = rows.filter((r) => r.text !== "");
  const payload = JSON.stringify({
    supplierId,
    paymentDate: date,
    paidFromAccountId: Number(deposit) || null,
    method,
    reference,
    notes,
    amount: amount.toFixed(2),
    exchangeRate: currency && accountCurrency === currency ? rateText : null,
    baseAmount: currency && accountCurrency === null ? baseText : null,
    allocations: sent.map((r) => ({ billId: r.inv.id, amount: r.text })),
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
            <label className={label} htmlFor="pay-supplier">Supplier</label>
            <select
              id="pay-supplier"
              value={supplierId ?? ""}
              onChange={(e) => {
                const query = new URLSearchParams({
                  ...(e.target.value ? { supplier: e.target.value } : {}),
                }).toString();
                router.replace(`/supplier-payments/new${query ? `?${query}` : ""}`);
              }}
              className={input}
            >
              <option value="">Select supplier…</option>
              {suppliers.map((c) => (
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
              placeholder="Transfer reference or cheque number (optional)"
              className={input}
            />
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor="pay-amount">Amount paid{currency ? ` (${currency})` : ""}</label>
            <input
              id="pay-amount"
              inputMode="decimal"
              autoComplete="off"
              value={paid}
              onChange={(e) => setPaid(e.target.value)}
              placeholder={total.gt(0) ? `${total.toFixed(2)} (the total applied)` : "0.00"}
              aria-invalid={paidBad || overApplied || undefined}
              aria-describedby={overApplied || leftOver.gt(0) ? "pay-amount-hint" : undefined}
              className={`${input} text-right tabular-nums`}
            />
            {overApplied ? (
              <p id="pay-amount-hint" className="mt-1 text-xs text-red-700">You applied {cur(total)}, more than was paid</p>
            ) : (
              leftOver.gt(0) && (
                <p id="pay-amount-hint" className="mt-1 text-xs text-slate-600">
                  {cur(leftOver)} is left as supplier credit, to apply to later bills or get refunded.
                </p>
              )
            )}
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor="pay-date">Date paid</label>
            <input id="pay-date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} className={input} />
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor="pay-deposit">Paid from</label>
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
            verb="left"
          />
        </div>
      </section>

      {supplierId !== null && money(existingCredit).gt(0) && (
        <div className="rounded-md border border-navy-200 bg-navy-50 px-4 py-3 text-sm text-navy-900">
          You already have {cur(existingCredit)} of unused credit with this supplier.{" "}
          <Link href={`/suppliers/${supplierId}/apply-credit`} className="font-medium underline">
            Apply it to bills
          </Link>{" "}
          instead of paying new money.
        </div>
      )}

      {supplierId !== null && (
        <div className="overflow-x-auto rounded-[10px] border border-slate-300 bg-white">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
            <h2 className="text-sm font-semibold">Unpaid bills</h2>
            {bills.length > 0 && (
              <button
                type="button"
                className={btn.ghost}
                onClick={() => setApplied(Object.fromEntries(bills.map((i) => [i.id, cents(i.balance)])))}
              >
                Pay all ({cur(totalOwed)})
              </button>
            )}
          </div>
          {bills.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-neutral-500">
              You owe this supplier nothing. Enter the amount paid to keep it as a prepayment (supplier credit).
            </p>
          ) : (
            <table className="w-full min-w-[640px]">
              <thead className="border-b border-slate-200">
                <tr>
                  <th className={th}>Bill</th>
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
                      <td className={td}>
                        {inv.label}
                        {inv.supplierReference && <div className="text-xs text-neutral-500">{inv.supplierReference}</div>}
                      </td>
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
                          aria-describedby={err ? `spay-err-${inv.id}` : undefined}
                          className={`${input} text-right tabular-nums`}
                        />
                        {err && <p id={`spay-err-${inv.id}`} className="mt-1 text-right text-xs text-red-700">{err}</p>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="border-t border-neutral-200">
                <tr>
                  <td colSpan={4} className={`${tdRight} font-semibold`}>
                    Applied to bills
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
          Recording it posts Dr Accounts Payable / Cr the account paid from. Anything not applied to bills stays as
          supplier credit. Payments cannot be edited; void one to correct it.
          {currency && " A difference between this payment's rate and the bills' rates is posted as an exchange gain or loss."}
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
