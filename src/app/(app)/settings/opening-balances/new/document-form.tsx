"use client";

import { useActionState, useState } from "react";
import { createOpeningDocumentAction } from "@/app/actions/opening";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { FormError, submitWithoutReset } from "@/components/action-form";
import { RateField, effectiveRate, type FxData } from "@/components/rate-field";
import { BoxTitle, btn, input, label, Notice } from "@/components/ui";

type Kind = "invoice" | "credit-note" | "bill" | "supplier-credit";

const WORDS: Record<Kind, { party: string; reference: string; amount: string; save: string }> = {
  invoice: {
    party: "Customer",
    reference: "Invoice number in the old system",
    amount: "Amount still unpaid",
    save: "Add invoice",
  },
  "credit-note": {
    party: "Customer",
    reference: "Reference in the old system",
    amount: "Credit not yet used",
    save: "Add credit",
  },
  bill: { party: "Supplier", reference: "Supplier's invoice number", amount: "Amount still unpaid", save: "Add bill" },
  "supplier-credit": {
    party: "Supplier",
    reference: "Supplier's reference",
    amount: "Credit not yet used",
    save: "Add credit",
  },
};

/** One unpaid invoice or bill, or one unused credit, brought over from another system. Posted when saved. */
export function OpeningDocumentForm({
  kind,
  parties,
  defaultDate,
  defaultPartyId,
  added,
  fx,
}: {
  kind: Kind;
  /** `currency`: null = the base currency. */
  parties: Array<{ id: number; name: string; currency: string | null }>;
  defaultDate: string;
  defaultPartyId: number | null;
  /** How many were added in a row with "enter another". */
  added: number;
  /** Given for companies that use a foreign currency. */
  fx?: FxData;
}) {
  const [state, action, pending] = useActionState(createOpeningDocumentAction, null);
  const words = WORDS[kind];
  const hasDue = kind === "invoice" || kind === "bill";
  const [party, setParty] = useState(
    defaultPartyId && parties.some((p) => p.id === defaultPartyId) ? String(defaultPartyId) : "",
  );
  const [date, setDate] = useState(defaultDate);
  const [dueDate, setDueDate] = useState("");
  const [reference, setReference] = useState("");
  const [amount, setAmount] = useState("");
  const [rate, setRate] = useState("");
  const [notes, setNotes] = useState("");

  const currency = parties.find((p) => String(p.id) === party)?.currency ?? null;
  const amt = parseQuantityLike(amount);
  const bad = amount.trim() !== "" && (!amt || amt.decimalPlaces() > 2 || amt.lte(0));
  const eff = fx && currency ? effectiveRate(fx, currency, date, rate) : null;
  const rateOk = !currency || !fx || Boolean(eff && eff.rate && !eff.invalid);
  const canPost = party !== "" && date !== "" && amt !== null && !bad && rateOk;

  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-6">
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="added" value={added} />
      <FormError state={state} />
      {added > 0 && !state?.error && (
        <Notice>Added and posted. Enter the next one, or go back to Opening balances.</Notice>
      )}
      <section>
        <BoxTitle>Details</BoxTitle>
        <div className="grid grid-cols-1 gap-4 rounded-[10px] border border-slate-300 bg-white p-4 sm:grid-cols-6">
          <div className="sm:col-span-3">
            <label className={label} htmlFor="opening-party">{words.party}</label>
            <select
              id="opening-party"
              name="partyId"
              required
              value={party}
              onChange={(e) => setParty(e.target.value)}
              className={input}
            >
              <option value="">Select…</option>
              {parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {fx && p.currency ? ` (${p.currency})` : ""}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-3">
            <label className={label} htmlFor="opening-reference">{words.reference}</label>
            <input
              id="opening-reference"
              name="reference"
              maxLength={100}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              className={input}
            />
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor="opening-amount">
              {words.amount}
              {currency ? ` (${currency})` : ""}
            </label>
            <input
              id="opening-amount"
              name="amount"
              inputMode="decimal"
              autoComplete="off"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              aria-invalid={bad || undefined}
              aria-describedby="opening-amount-hint"
              className={`${input} text-right tabular-nums`}
            />
            <p id="opening-amount-hint" className={`mt-1 text-xs ${bad ? "text-red-700" : "text-slate-500"}`}>
              {bad ? "A positive amount with at most 2 decimals" : "Tax included; no tax is posted"}
            </p>
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor="opening-date">Opening date</label>
            <input
              id="opening-date"
              name="date"
              type="date"
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className={input}
            />
            <p className="mt-1 text-xs text-slate-500">When it enters these books</p>
          </div>
          {hasDue && (
            <div className="sm:col-span-2">
              <label className={label} htmlFor="opening-due">Due date</label>
              <input
                id="opening-due"
                name="dueDate"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className={input}
              />
              <p className="mt-1 text-xs text-slate-500">
                The original one, even if it has passed. Blank: the opening date
              </p>
            </div>
          )}
          <RateField
            id="opening-rate"
            className="sm:col-span-3"
            fx={fx}
            currency={currency}
            date={date}
            value={rate}
            onChange={setRate}
            amount={amt && !bad ? amt : null}
            amountLabel="Booked at"
          />
          {currency && <input type="hidden" name="exchangeRate" value={rate} />}
          <div className="sm:col-span-6">
            <label className={label} htmlFor="opening-notes">Notes</label>
            <input
              id="opening-notes"
              name="notes"
              maxLength={2000}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className={input}
            />
          </div>
        </div>
      </section>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="submit" name="intent" value="another" disabled={pending || !canPost} className={btn.secondary}>
          {pending ? "Posting…" : `${words.save} and enter another`}
        </button>
        <button type="submit" name="intent" value="done" disabled={pending || !canPost} className={btn.primary}>
          {pending ? "Posting…" : words.save}
        </button>
      </div>
    </form>
  );
}
