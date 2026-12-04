"use client";

import Link from "next/link";
import { useActionState, useId, useState } from "react";
import { saveInvoiceAction } from "@/app/actions/invoicing";
import { invoiceTotals, lineAmounts, parseQuantityLike } from "@/lib/invoicing/calc";
import { formatMoney, money } from "@/lib/money";
import { FormError } from "./action-form";
import { btn, input, label } from "./ui";

export interface CustomerOption {
  id: number;
  name: string;
}

export interface RevenueAccountOption {
  id: number;
  code: string;
  name: string;
}

interface Line {
  key: number;
  description: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
  revenueAccountId: string;
}

export interface InvoiceFormInitial {
  customerId: number | null;
  issueDate: string;
  dueDate: string;
  reference: string;
  notes: string;
  lines: Array<{ description: string; quantity: string; unitPrice: string; taxRate: string; revenueAccountId: number }>;
}

let nextKey = 1;

/** Shows a stored number without needless zeros: "2.5000" -> "2.5", "100.0000" -> "100". */
function editable(stored: string, minDecimals = 0): string {
  const d = money(stored);
  return d.toFixed(Math.max(minDecimals, d.decimalPlaces()));
}

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number | null {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Number.isNaN(a) || Number.isNaN(b) ? null : Math.round((b - a) / 86_400_000);
}

const TERMS = [
  { days: 0, label: "Due on receipt" },
  { days: 15, label: "Net 15" },
  { days: 30, label: "Net 30" },
  { days: 45, label: "Net 45" },
  { days: 60, label: "Net 60" },
];

const isBlank = (l: Line) => !l.description.trim() && !l.quantity.trim() && !l.unitPrice.trim();

export function InvoiceForm({
  customers,
  revenueAccounts,
  invoiceId = null,
  initial,
  defaultDate,
  canIssue,
}: {
  customers: CustomerOption[];
  revenueAccounts: RevenueAccountOption[];
  invoiceId?: number | null;
  initial?: InvoiceFormInitial;
  defaultDate: string;
  /** False when invoice settings are incomplete (no receivable account). */
  canIssue: boolean;
}) {
  const formId = useId();
  const [state, action, pending] = useActionState(saveInvoiceAction.bind(null, invoiceId), null);
  const defaultAccount = revenueAccounts[0] ? String(revenueAccounts[0].id) : "";
  const blankLine = (): Line => ({
    key: nextKey++,
    description: "",
    quantity: "1",
    unitPrice: "",
    taxRate: "",
    revenueAccountId: defaultAccount,
  });

  const [customerId, setCustomerId] = useState(initial?.customerId ? String(initial.customerId) : "");
  const [issueDate, setIssueDate] = useState(initial?.issueDate ?? defaultDate);
  const [dueDate, setDueDate] = useState(initial?.dueDate || addDays(initial?.issueDate || defaultDate, 30));
  const [reference, setReference] = useState(initial?.reference ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [lines, setLines] = useState<Line[]>(() =>
    initial?.lines.length
      ? initial.lines.map((l) => ({
          key: nextKey++,
          description: l.description,
          quantity: editable(l.quantity),
          unitPrice: editable(l.unitPrice, 2),
          taxRate: money(l.taxRate).isZero() ? "" : editable(l.taxRate),
          revenueAccountId: String(l.revenueAccountId),
        }))
      : [blankLine()],
  );

  // Rows that will be submitted (fully blank rows are ignored), with their row index.
  const sent = lines.map((l, i) => ({ l, i })).filter(({ l }) => !isBlank(l));

  const computed = lines.map((l) => {
    if (isBlank(l)) return { problem: null, amount: null, taxAmount: null };
    const quantity = parseQuantityLike(l.quantity);
    const unitPrice = parseQuantityLike(l.unitPrice);
    const taxRate = l.taxRate.trim() === "" ? money(0) : parseQuantityLike(l.taxRate);
    let problem: string | null = null;
    if (!l.description.trim()) problem = "Enter a description";
    else if (!quantity || quantity.lte(0)) problem = "Enter a quantity above zero";
    else if (!unitPrice) problem = "Enter a price";
    else if (!taxRate || taxRate.gt(100)) problem = "Tax rate must be 0–100%";
    else if (!l.revenueAccountId) problem = "Choose a revenue account";
    if (!quantity || !unitPrice || !taxRate || taxRate.gt(100)) return { problem, amount: null, taxAmount: null };
    return { problem, ...lineAmounts(quantity, unitPrice, taxRate) };
  });
  const totals = invoiceTotals(
    computed.filter((c) => c.amount !== null).map((c) => ({ amount: c.amount!, taxAmount: c.taxAmount! })),
  );

  const serverLineErrors: Record<number, string> = {};
  for (const [k, msg] of Object.entries(state?.lineErrors ?? {})) {
    if (sent[Number(k)]) serverLineErrors[sent[Number(k)].i] = msg;
  }

  const headerOk = customerId !== "" && issueDate !== "" && dueDate !== "" && dueDate >= issueDate;
  const linesOk = sent.length > 0 && computed.every((c) => c.problem === null);
  const canSave = headerOk && linesOk;
  const issueReady = canSave && totals.total.gt(0) && canIssue;
  const terms = daysBetween(issueDate, dueDate);

  const payload = JSON.stringify({
    customerId: Number(customerId) || null,
    issueDate,
    dueDate,
    reference,
    notes,
    lines: sent.map(({ l }) => ({
      description: l.description,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      taxRate: l.taxRate,
      revenueAccountId: Number(l.revenueAccountId) || null,
    })),
  });

  function update(key: number, patch: Partial<Line>) {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function changeIssueDate(next: string) {
    // Keep the payment terms when the issue date moves.
    const keep = daysBetween(issueDate, dueDate);
    setIssueDate(next);
    if (keep !== null && keep >= 0 && next) setDueDate(addDays(next, keep));
  }

  const showProblems = Boolean(state?.error);

  return (
    <form action={action} className="space-y-6">
      <input type="hidden" name="payload" value={payload} />
      <FormError state={state} />

      <div className="grid gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-6">
        <div className="sm:col-span-3">
          <label className={label} htmlFor={`${formId}-customer`}>Customer</label>
          <select
            id={`${formId}-customer`}
            required
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
            className={input}
          >
            <option value="">Select customer…</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <Link href="/customers/new?returnTo=invoice" className="mt-1 inline-block text-xs text-slate-500 underline hover:text-slate-900">
            + New customer
          </Link>
        </div>
        <div className="sm:col-span-3">
          <label className={label} htmlFor={`${formId}-ref`}>Reference / PO number</label>
          <input
            id={`${formId}-ref`}
            maxLength={100}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="Optional"
            className={input}
          />
        </div>
        <div className="sm:col-span-2">
          <label className={label} htmlFor={`${formId}-issue`}>Issue date</label>
          <input
            id={`${formId}-issue`}
            type="date"
            required
            value={issueDate}
            onChange={(e) => changeIssueDate(e.target.value)}
            className={input}
          />
        </div>
        <div className="sm:col-span-2">
          <label className={label} htmlFor={`${formId}-terms`}>Terms</label>
          <select
            id={`${formId}-terms`}
            value={TERMS.some((t) => t.days === terms) ? String(terms) : "custom"}
            onChange={(e) => e.target.value !== "custom" && setDueDate(addDays(issueDate, Number(e.target.value)))}
            className={input}
          >
            {TERMS.map((t) => (
              <option key={t.days} value={t.days}>
                {t.label}
              </option>
            ))}
            <option value="custom">Custom</option>
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className={label} htmlFor={`${formId}-due`}>Due date</label>
          <input
            id={`${formId}-due`}
            type="date"
            required
            min={issueDate}
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
            className={`${input} ${dueDate && issueDate && dueDate < issueDate ? "border-red-400" : ""}`}
          />
          {dueDate && issueDate && dueDate < issueDate && (
            <p className="mt-1 text-xs text-red-700">Due date is before the issue date</p>
          )}
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[860px]">
          <thead className="bg-slate-50">
            <tr className="text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <th className="px-3 py-2">Description</th>
              <th className="w-24 px-3 py-2 text-right">Qty</th>
              <th className="w-32 px-3 py-2 text-right">Unit price</th>
              <th className="w-24 px-3 py-2 text-right">Tax %</th>
              <th className="w-52 px-3 py-2">Revenue account</th>
              <th className="w-32 px-3 py-2 text-right">Amount</th>
              <th className="w-10 px-2 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l, i) => {
              const c = computed[i];
              const problem = serverLineErrors[i] ?? (showProblems ? c.problem : null);
              return (
                <tr key={l.key} className="align-top">
                  <td className="px-3 py-2">
                    <input
                      aria-label={`Line ${i + 1} description`}
                      value={l.description}
                      maxLength={500}
                      onChange={(e) => update(l.key, { description: e.target.value })}
                      placeholder="Product or service"
                      className={input}
                    />
                    {problem && <p className="mt-1 text-xs text-red-700">{problem}</p>}
                  </td>
                  {(
                    [
                      ["quantity", "1"],
                      ["unitPrice", "0.00"],
                      ["taxRate", "0"],
                    ] as const
                  ).map(([field, placeholder]) => {
                    const value = l[field];
                    const bad = value.trim() !== "" && parseQuantityLike(value) === null;
                    return (
                      <td key={field} className="px-3 py-2">
                        <input
                          aria-label={`Line ${i + 1} ${field === "unitPrice" ? "unit price" : field === "taxRate" ? "tax rate" : "quantity"}`}
                          inputMode="decimal"
                          autoComplete="off"
                          value={value}
                          placeholder={placeholder}
                          onChange={(e) => update(l.key, { [field]: e.target.value })}
                          className={`${input} text-right tabular-nums ${bad ? "border-red-400 focus:border-red-500 focus:ring-red-500" : ""}`}
                        />
                      </td>
                    );
                  })}
                  <td className="px-3 py-2">
                    <select
                      aria-label={`Line ${i + 1} revenue account`}
                      value={l.revenueAccountId}
                      onChange={(e) => update(l.key, { revenueAccountId: e.target.value })}
                      className={input}
                    >
                      <option value="">Select…</option>
                      {revenueAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.code} · {a.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2 pt-3.5 text-right text-sm tabular-nums text-slate-900">
                    {c.amount ? formatMoney(c.amount) : ""}
                    {c.taxAmount && c.taxAmount.gt(0) && (
                      <div className="text-xs text-slate-500">+{formatMoney(c.taxAmount)} tax</div>
                    )}
                  </td>
                  <td className="px-2 py-2 text-center">
                    <button
                      type="button"
                      onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : ls))}
                      disabled={lines.length <= 1}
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
        </table>
        <div className="border-t border-slate-200 bg-slate-50 px-3 py-2">
          <button type="button" onClick={() => setLines((ls) => [...ls, blankLine()])} className={btn.ghost}>
            + Add line
          </button>
        </div>
      </div>

      <div className="grid gap-6 sm:grid-cols-[1fr_18rem]">
        <div>
          <label className={label} htmlFor={`${formId}-notes`}>Notes for the customer</label>
          <textarea
            id={`${formId}-notes`}
            rows={3}
            maxLength={2000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Payment instructions, thank-you note… (optional)"
            className={input}
          />
        </div>
        <dl className="space-y-1 self-start rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-sm">
          <div className="flex justify-between">
            <dt className="text-slate-500">Subtotal</dt>
            <dd className="tabular-nums">{formatMoney(totals.subtotal)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-500">Tax</dt>
            <dd className="tabular-nums">{formatMoney(totals.taxTotal)}</dd>
          </div>
          <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-semibold">
            <dt>Total</dt>
            <dd className="tabular-nums">{formatMoney(totals.total)}</dd>
          </div>
        </dl>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="text-sm text-slate-500">
          {canIssue
            ? "Drafts can be edited any time. Issuing assigns the invoice number and posts it to the ledger."
            : "Set the Accounts Receivable account in Invoice settings before issuing. You can still save drafts."}
        </p>
        <div className="flex gap-2">
          <button type="submit" name="intent" value="draft" disabled={!canSave || pending} className={btn.secondary}>
            Save draft
          </button>
          <button
            type="submit"
            name="intent"
            value="issue"
            disabled={!issueReady || pending}
            className={btn.primary}
            title="Assign the invoice number and post it. Issued invoices cannot be edited."
            onClick={(e) => {
              if (!window.confirm("Issue this invoice? It gets a number, is posted to the ledger and can no longer be edited."))
                e.preventDefault();
            }}
          >
            {pending ? "Saving…" : "Save & issue"}
          </button>
        </div>
      </div>
    </form>
  );
}
