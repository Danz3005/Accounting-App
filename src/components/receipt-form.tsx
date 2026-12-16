"use client";

import Link from "next/link";
import { useActionState, useId, useState } from "react";
import { saveReceiptAction } from "@/app/actions/inventory";
import { costIn } from "@/lib/inventory/costing";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { formatRate, toBase } from "@/lib/currency/convert";
import { formatMoney, money } from "@/lib/money";
import { effectiveRate, RateField, type FxData } from "./rate-field";
import type { AccountOption } from "./account-select";
import { FormError, submitWithoutReset } from "./action-form";
import { blankStockLine, isBlankStockLine, rowErrors, StockLinesTable, type StockItemOption, type StockLine } from "./stock-lines";
import { btn, input, label, BoxTitle } from "./ui";
import { ModalCancel, ModalFromField } from "@/components/route-modal";

export interface Option {
  id: number;
  name: string;
  /** The supplier's currency; null or absent = the base currency. */
  currency?: string | null;
}

export interface LocationOption {
  id: number;
  code: string;
  name: string;
}

export interface ReceiptFormInitial {
  supplierId: number | null;
  locationId: number | null;
  receiptDate: string;
  reference: string;
  notes: string;
  creditAccountId: number | null;
  /** Foreign-currency suppliers: the rate saved on the draft (blank = the rate table's when posted). */
  exchangeRate?: string | null;
  lines: Array<{ itemId: number; quantity: string; unitCost: string }>;
}

const editable = (stored: string, min = 0) => {
  const d = money(stored);
  return d.toFixed(Math.max(min, d.decimalPlaces()));
};

export function ReceiptForm({
  suppliers,
  locations,
  items,
  creditAccounts,
  defaultCreditAccountId,
  receiptId = null,
  initial,
  defaultDate,
  payableAccountId = null,
  fx,
}: {
  suppliers: Option[];
  locations: LocationOption[];
  items: StockItemOption[];
  creditAccounts: AccountOption[];
  defaultCreditAccountId: number | null;
  receiptId?: number | null;
  initial?: Partial<ReceiptFormInitial>;
  defaultDate: string;
  /** Accounts Payable: the only account a foreign supplier's receipt can be owed on. */
  payableAccountId?: number | null;
  /** Given for companies that use a foreign currency. */
  fx?: FxData;
}) {
  const formId = useId();
  const [state, action, pending] = useActionState(saveReceiptAction.bind(null, receiptId), null);
  const [supplierId, setSupplierId] = useState(initial?.supplierId ? String(initial.supplierId) : "");
  const [locationId, setLocationId] = useState(
    String(initial?.locationId ?? (locations.length === 1 ? locations[0].id : "")),
  );
  const [receiptDate, setReceiptDate] = useState(initial?.receiptDate ?? defaultDate);
  const [reference, setReference] = useState(initial?.reference ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [typedCreditAccountId, setCreditAccountId] = useState(
    String(initial?.creditAccountId ?? defaultCreditAccountId ?? ""),
  );
  const [rateText, setRateText] = useState(initial?.exchangeRate ? formatRate(initial.exchangeRate) : "");
  // Unit costs are in the supplier's currency (null = base); stock is valued in base at the receipt's rate.
  const currency = suppliers.find((s) => String(s.id) === supplierId)?.currency ?? null;
  const rate = effectiveRate(fx, currency, receiptDate, rateText);
  // A foreign supplier's receipt always becomes a bill on Accounts Payable.
  const creditAccountId = currency ? String(payableAccountId ?? "") : typedCreditAccountId;
  const [lines, setLines] = useState<StockLine[]>(() =>
    initial?.lines?.length
      ? initial.lines.map((l) => ({
          ...blankStockLine(),
          itemId: String(l.itemId),
          quantity: editable(l.quantity),
          unitCost: editable(l.unitCost, 2),
        }))
      : [blankStockLine()],
  );

  const sent = lines.filter((l) => !isBlankStockLine(l));
  const problems = sent.map((l) => {
    const q = parseQuantityLike(l.quantity);
    const c = parseQuantityLike(l.unitCost);
    return !l.itemId || !q || q.lte(0) || !c;
  });
  const total = sent.reduce((s, l) => {
    const q = parseQuantityLike(l.quantity);
    const c = parseQuantityLike(l.unitCost);
    return q && c ? s.plus(costIn(q, c)) : s;
  }, money(0));
  const headerOk = supplierId !== "" && locationId !== "" && receiptDate !== "" && creditAccountId !== "";
  const canSave = headerOk && sent.length > 0 && !problems.some(Boolean) && !rate.invalid;
  const canPostFx = !currency || rate.rate !== null;

  const payload = JSON.stringify({
    supplierId: Number(supplierId) || null,
    locationId: Number(locationId) || null,
    receiptDate,
    reference,
    notes,
    creditAccountId: Number(creditAccountId) || null,
    exchangeRate: currency ? rateText : null,
    lines: sent.map((l) => ({ itemId: Number(l.itemId) || null, quantity: l.quantity, unitCost: l.unitCost })),
  });

  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-6">
      <ModalFromField />
      <input type="hidden" name="payload" value={payload} />
      <FormError state={state} />

      <section>
        <BoxTitle>Receipt details</BoxTitle>
        <div className="grid grid-cols-1 gap-4 rounded-[10px] border border-slate-300 bg-white p-4 sm:grid-cols-6">
          <div className="sm:col-span-3">
            <label className={label} htmlFor={`${formId}-supplier`}>Supplier</label>
            <select
              id={`${formId}-supplier`}
              required
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
              className={input}
            >
              <option value="">Select supplier…</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <Link href="/suppliers/new?returnTo=receipt" className="mt-1 inline-block text-xs text-slate-500 underline hover:text-slate-900">
              + New supplier
            </Link>
          </div>
          <div className="sm:col-span-3">
            <label className={label} htmlFor={`${formId}-ref`}>Supplier reference</label>
            <input
              id={`${formId}-ref`}
              maxLength={100}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="Delivery note or bill number (optional)"
              className={input}
            />
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor={`${formId}-loc`}>Received at</label>
            <select
              id={`${formId}-loc`}
              required
              value={locationId}
              onChange={(e) => setLocationId(e.target.value)}
              className={input}
            >
              <option value="">Select location…</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor={`${formId}-date`}>Date received</label>
            <input
              id={`${formId}-date`}
              type="date"
              required
              value={receiptDate}
              onChange={(e) => setReceiptDate(e.target.value)}
              className={input}
            />
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor={`${formId}-credit`}>Paid from / owed on</label>
            <select
              id={`${formId}-credit`}
              required
              disabled={Boolean(currency)}
              value={creditAccountId}
              onChange={(e) => setCreditAccountId(e.target.value)}
              className={input}
            >
              <option value="">Select account…</option>
              {creditAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} · {a.name}
                </option>
              ))}
            </select>
            <p className={`mt-1 text-xs ${currency && !creditAccountId ? "text-red-700" : "text-slate-500"}`}>
              {!currency
                ? "Accounts Payable if you pay later, or a cash or bank account."
                : creditAccountId
                  ? `A ${currency} supplier's receipt goes on Accounts Payable; pay the bill with a supplier payment.`
                  : "Set the Accounts Payable account in Bills settings first."}
            </p>
          </div>
          <RateField
            id={`${formId}-rate`}
            className="sm:col-span-2"
            fx={fx}
            currency={currency}
            date={receiptDate}
            value={rateText}
            onChange={setRateText}
            amount={total}
            amountLabel="Stock value"
          />
        </div>
      </section>

      <StockLinesTable
        items={items}
        lines={lines}
        setLines={setLines}
        locationId={Number(locationId) || null}
        mode="receipt"
        lineErrors={rowErrors(lines, state?.lineErrors)}
      />

      <div className="grid grid-cols-1 gap-6 sm:grid-cols-[minmax(0,1fr)_18rem]">
        <div>
          <label className={label} htmlFor={`${formId}-notes`}>Notes</label>
          <textarea
            id={`${formId}-notes`}
            rows={3}
            maxLength={2000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional"
            className={input}
          />
        </div>
        <dl className="self-start rounded-[10px] border border-slate-300 bg-white p-4 text-sm">
          <div className="flex justify-between text-base font-semibold">
            <dt>Total cost{currency ? ` (${currency})` : ""}</dt>
            <dd className="tabular-nums">{formatMoney(total)}</dd>
          </div>
          {currency && fx && rate.rate && total.gt(0) && (
            <div className="mt-1 flex justify-between text-xs text-neutral-500">
              <dt>
                Stock value in {fx.base} at {formatRate(rate.rate)}
              </dt>
              <dd className="tabular-nums">{formatMoney(toBase(total, rate.rate))}</dd>
            </div>
          )}
        </dl>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="text-sm text-neutral-500">
          Drafts change nothing. Posting adds the stock and records Dr Inventory / Cr the account above.
        </p>
        <div className="flex gap-2">
          <ModalCancel className={btn.secondary} />
          <button type="submit" name="intent" value="draft" disabled={!canSave || pending} className={btn.secondary}>
            Save draft
          </button>
          <button
            type="submit"
            name="intent"
            value="post"
            disabled={!canSave || !canPostFx || total.lte(0) || pending}
            className={btn.primary}
            onClick={(e) => {
              if (!window.confirm("Post this receipt? The stock is added and the cost is posted to the ledger.")) e.preventDefault();
            }}
          >
            {pending ? "Saving…" : "Save & post"}
          </button>
        </div>
      </div>
    </form>
  );
}
