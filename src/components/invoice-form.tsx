"use client";

import Link from "next/link";
import Decimal from "decimal.js";
import { useActionState, useId, useRef, useState } from "react";
import { saveCreditNoteAction, saveRecurringAction } from "@/app/actions/credits";
import { saveInvoiceAction } from "@/app/actions/invoicing";
import { invoiceTotals, lineAmounts, parseQuantityLike } from "@/lib/invoicing/calc";
import { formatRate, toBase } from "@/lib/currency/convert";
import { formatMoney, inCurrency, money } from "@/lib/money";
import { FormError, submitWithoutReset } from "./action-form";
import { CustomerForm } from "./customer-form";
import { useRouteModal } from "./route-modal";
import { LineItemBox } from "./line-item-box";
import { WithSidePanel } from "./side-panel";
import { effectiveRate, RateField, type FxData } from "./rate-field";
import { taxChoice, TaxSelect, type TaxCodeOption } from "./tax-select";
import { btn, input, label, BoxTitle } from "./ui";

export interface CustomerOption {
  id: number;
  name: string;
  /** The customer's currency; null or absent = the base currency. */
  currency?: string | null;
}

export interface RevenueAccountOption {
  id: number;
  code: string;
  name: string;
}

export interface CatalogItemOption {
  id: number;
  name: string;
  sku: string | null;
  description: string | null;
  unit: string;
  salePrice: string;
  taxRate: string;
  taxCodeId: number | null;
  revenueAccountId: number | null;
  /** Quantity per location id for stocked items (inventory on); null otherwise. */
  stock: Record<number, string> | null;
}

export interface LocationOption {
  id: number;
  code: string;
  name: string;
}

interface Line {
  key: number;
  itemId: string;
  description: string;
  quantity: string;
  unitPrice: string;
  /** The rate the totals are computed with: the tax code's, or a bare rate from before tax codes. */
  taxRate: string;
  taxCodeId: string;
  revenueAccountId: string;
  returnToStock: boolean;
}

/** What a credit note form knows about the invoice it credits. */
export interface CreditedInvoice {
  id: number;
  label: string;
  issueDate: string;
  /** How much more can be credited on it. */
  room: string;
  /** Foreign invoices: the rate it was booked at, which the credit note follows. */
  exchangeRate?: string | null;
  /** Quantity still returnable per stocked item id. */
  returnable: Record<number, string>;
}

export type RecurringFrequencyOption = "weekly" | "monthly" | "quarterly" | "yearly";

export interface RecurringFields {
  name: string;
  frequency: RecurringFrequencyOption;
  intervalCount: string;
  endDate: string;
  dueDays: string;
  /** Start and frequency are fixed once the schedule has run. */
  locked: boolean;
}

const FREQUENCIES: Array<{
  value: RecurringFrequencyOption;
  one: string;
  many: string;
}> = [
  { value: "weekly", one: "Week", many: "weeks" },
  { value: "monthly", one: "Month", many: "months" },
  { value: "quarterly", one: "Quarter", many: "quarters" },
  { value: "yearly", one: "Year", many: "years" },
];

export interface InvoiceFormInitial {
  customerId: number | null;
  issueDate: string;
  dueDate: string;
  reference: string;
  notes: string;
  locationId?: number | null;
  /** Foreign-currency customers: the rate saved on the draft (blank = the rate table's when issued). */
  exchangeRate?: string | null;
  lines: Array<{
    itemId?: number | null;
    description: string;
    quantity: string;
    unitPrice: string;
    taxRate: string;
    taxCodeId?: number | null;
    revenueAccountId: number;
    returnToStock?: boolean;
  }>;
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

const isBlank = (l: Line) => !l.itemId && !l.description.trim() && !l.quantity.trim() && !l.unitPrice.trim();

/**
 * The sales document form: invoices (default), credit notes (mode
 * "credit-note", optionally crediting an invoice, with returns to stock) and
 * recurring invoice schedules (mode "recurring"). Lines and totals work the
 * same for all three (calc.ts).
 */
export function InvoiceForm({
  mode = "invoice",
  customers,
  revenueAccounts,
  items = [],
  taxCodes = [],
  locations = [],
  invoiceId = null,
  initial,
  defaultDate,
  canIssue,
  creditedInvoice = null,
  recurring,
  fx,
}: {
  mode?: "invoice" | "credit-note" | "recurring";
  customers: CustomerOption[];
  revenueAccounts: RevenueAccountOption[];
  /** Catalog items to pick from on each line. */
  items?: CatalogItemOption[];
  /** The company's tax codes, picked on each line. */
  taxCodes?: TaxCodeOption[];
  /** Ship-from locations; empty when inventory is off. */
  locations?: LocationOption[];
  invoiceId?: number | null;
  initial?: InvoiceFormInitial;
  defaultDate: string;
  /** False when invoice settings are incomplete (no receivable account). */
  canIssue: boolean;
  /** Credit notes: the invoice being credited, if any. */
  creditedInvoice?: CreditedInvoice | null;
  /** Recurring schedules: the schedule fields. */
  recurring?: RecurringFields;
  /** Given for companies that use a foreign currency. */
  fx?: FxData;
}) {
  const formId = useId();
  // In the pop-up over the invoice list: a Cancel button, and "Save draft" returns to the list.
  const modal = useRouteModal();
  const save =
    mode === "credit-note" ? saveCreditNoteAction : mode === "recurring" ? saveRecurringAction : saveInvoiceAction;
  const [state, action, pending] = useActionState(save.bind(null, invoiceId), null);
  const isCredit = mode === "credit-note";
  const isRecurring = mode === "recurring";
  const defaultAccount = revenueAccounts[0] ? String(revenueAccounts[0].id) : "";
  const blankLine = (): Line => ({
    key: nextKey++,
    itemId: "",
    description: "",
    quantity: "1",
    unitPrice: "",
    taxRate: "",
    taxCodeId: "",
    revenueAccountId: defaultAccount,
    returnToStock: false,
  });

  const [customerId, setCustomerId] = useState(initial?.customerId ? String(initial.customerId) : "");
  // "+ New customer" opens the customer form beside this one; a customer saved there joins the list
  // (until the refreshed page lists them) and is selected.
  const [newCustomerOpen, setNewCustomerOpen] = useState(false);
  const [addedCustomers, setAddedCustomers] = useState<CustomerOption[]>([]);
  const [justAdded, setJustAdded] = useState("");
  const newCustomerButton = useRef<HTMLButtonElement>(null);
  const extraCustomers = addedCustomers.filter((a) => !customers.some((c) => c.id === a.id));
  const customerOptions = extraCustomers.length
    ? [...customers, ...extraCustomers].sort((a, b) => a.name.localeCompare(b.name))
    : customers;
  const [issueDate, setIssueDate] = useState(initial?.issueDate ?? defaultDate);
  const [dueDate, setDueDate] = useState(initial?.dueDate || addDays(initial?.issueDate || defaultDate, 30));
  const [reference, setReference] = useState(initial?.reference ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [rateText, setRateText] = useState(initial?.exchangeRate ? formatRate(initial.exchangeRate) : "");
  const [name, setName] = useState(recurring?.name ?? "");
  const [frequency, setFrequency] = useState<RecurringFrequencyOption>(recurring?.frequency ?? "monthly");
  const [intervalCount, setIntervalCount] = useState(recurring?.intervalCount ?? "1");
  const [endDate, setEndDate] = useState(recurring?.endDate ?? "");
  const [dueDays, setDueDays] = useState(recurring?.dueDays ?? "30");
  const [locationId, setLocationId] = useState(
    String(initial?.locationId ?? (locations.length === 1 ? locations[0].id : "")),
  );
  const [lines, setLines] = useState<Line[]>(() =>
    initial?.lines.length
      ? initial.lines.map((l) => ({
          key: nextKey++,
          itemId: l.itemId ? String(l.itemId) : "",
          description: l.description,
          quantity: editable(l.quantity),
          unitPrice: editable(l.unitPrice, 2),
          ...taxChoice(taxCodes, l),
          revenueAccountId: String(l.revenueAccountId),
          returnToStock: Boolean(l.returnToStock),
        }))
      : [blankLine()],
  );

  const itemsById = new Map(items.map((it) => [String(it.id), it]));
  // Everything on the document is in the customer's currency (null = base).
  const currency = customerOptions.find((c) => String(c.id) === customerId)?.currency ?? null;
  // A credit note for an invoice is booked at that invoice's rate.
  const fixedRate =
    currency && creditedInvoice?.exchangeRate
      ? { rate: creditedInvoice.exchangeRate, why: `the rate of ${creditedInvoice.label}` }
      : undefined;
  const rate = fixedRate
    ? { rate: fixedRate.rate, invalid: false, fromTable: false }
    : effectiveRate(fx, currency, issueDate, rateText);
  const stockedLine = (l: Line) => Boolean(itemsById.get(l.itemId)?.stock);
  // Returns need inventory (locations), the credited invoice and a stocked item.
  const canReturn = (l: Line) => isCredit && locations.length > 0 && creditedInvoice !== null && stockedLine(l);
  const returning = (l: Line) => canReturn(l) && l.returnToStock;
  const shipsStock = isCredit
    ? lines.some((l) => !isBlank(l) && returning(l))
    : locations.length > 0 && lines.some((l) => !isBlank(l) && stockedLine(l));

  // Rows that will be submitted (fully blank rows are ignored), with their row index.
  const sent = lines.map((l, i) => ({ l, i })).filter(({ l }) => !isBlank(l));

  const computed = lines.map((l) => {
    if (isBlank(l)) return { problem: null, amount: null, taxAmount: null };
    const quantity = parseQuantityLike(l.quantity);
    const unitPrice = parseQuantityLike(l.unitPrice);
    const taxRate = l.taxRate.trim() === "" ? money(0) : parseQuantityLike(l.taxRate);
    let problem: string | null = null;
    const returnable = returning(l) ? money(creditedInvoice?.returnable[Number(l.itemId)] ?? 0) : null;
    if (!l.description.trim()) problem = "Enter a description";
    else if (!quantity || quantity.lte(0)) problem = "Enter a quantity above zero";
    else if (!unitPrice) problem = "Enter a price";
    else if (!taxRate || taxRate.gt(100)) problem = "Tax rate must be 0–100%";
    else if (!l.revenueAccountId) problem = "Choose a revenue account";
    else if (returnable && quantity.gt(returnable)) problem = `Only ${editable(returnable.toFixed(4))} can be returned`;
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

  const issueTooEarly = !!creditedInvoice && issueDate !== "" && issueDate < creditedInvoice.issueDate;
  const dueTooEarly = dueDate !== "" && issueDate !== "" && dueDate < issueDate;
  const dueDaysNum = Number(dueDays);
  const everyNum = Number(intervalCount);
  const datesOk = isCredit
    ? issueDate !== "" && (!creditedInvoice || issueDate >= creditedInvoice.issueDate)
    : isRecurring
      ? issueDate !== "" &&
        (endDate === "" || endDate >= issueDate) &&
        Number.isInteger(dueDaysNum) &&
        dueDaysNum >= 0 &&
        dueDaysNum <= 365 &&
        Number.isInteger(everyNum) &&
        everyNum >= 1 &&
        everyNum <= 52 &&
        name.trim() !== ""
      : issueDate !== "" && dueDate !== "" && dueDate >= issueDate;
  const headerOk = customerId !== "" && datesOk && (!shipsStock || locationId !== "");
  const linesOk = sent.length > 0 && computed.every((c) => c.problem === null);
  const canSave = headerOk && linesOk && !rate.invalid;
  const overRoom = creditedInvoice !== null && totals.total.gt(creditedInvoice.room);
  // A foreign document needs a rate to be issued (typed, or in the rate table).
  const issueReady = canSave && totals.total.gt(0) && canIssue && !overRoom && (!currency || rate.rate !== null);
  const terms = isRecurring ? (Number.isInteger(dueDaysNum) ? dueDaysNum : null) : daysBetween(issueDate, dueDate);

  const sentLines = sent.map(({ l }) => ({
    itemId: Number(l.itemId) || null,
    description: l.description,
    quantity: l.quantity,
    unitPrice: l.unitPrice,
    taxRate: l.taxRate,
    taxCodeId: Number(l.taxCodeId) || null,
    revenueAccountId: Number(l.revenueAccountId) || null,
    ...(isCredit ? { returnToStock: returning(l) } : {}),
  }));
  const location = shipsStock ? Number(locationId) || null : null;
  const payload = JSON.stringify(
    isCredit
      ? {
          customerId: Number(customerId) || null,
          invoiceId: creditedInvoice?.id ?? null,
          issueDate,
          reference,
          notes,
          locationId: location,
          exchangeRate: currency && !fixedRate ? rateText : null,
          lines: sentLines,
        }
      : isRecurring
        ? {
            customerId: Number(customerId) || null,
            name,
            frequency,
            intervalCount,
            startDate: issueDate,
            endDate: endDate || null,
            dueDays,
            reference,
            notes,
            // Schedules keep their ship-from even before they have stocked lines.
            locationId: Number(locationId) || null,
            lines: sentLines,
          }
        : {
            customerId: Number(customerId) || null,
            issueDate,
            dueDate,
            reference,
            notes,
            locationId: location,
            exchangeRate: currency ? rateText : null,
            lines: sentLines,
          },
  );

  function update(key: number, patch: Partial<Line>) {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  /** Picking a catalog item fills the line from it; the fields stay editable. */
  function pickItem(key: number, itemId: string) {
    const it = itemsById.get(itemId);
    if (!it) return update(key, { itemId: "" });
    // Catalog prices are in the base currency: converted at the document's rate for a foreign customer.
    const price =
      currency && rate.rate
        ? money(it.salePrice).div(rate.rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)
        : editable(it.salePrice, 2);
    update(key, {
      itemId,
      description: it.description || it.name,
      unitPrice: price,
      // The item's tax code, even one deactivated since: it shows as inactive and an invoice
      // must pick another, so a retired rate is never charged without a code.
      ...taxChoice(taxCodes, it),
      ...(it.revenueAccountId && revenueAccounts.some((a) => a.id === it.revenueAccountId)
        ? { revenueAccountId: String(it.revenueAccountId) }
        : {}),
    });
  }

  function changeIssueDate(next: string) {
    if (isCredit || isRecurring) return setIssueDate(next);
    // Keep the payment terms when the issue date moves.
    const keep = daysBetween(issueDate, dueDate);
    setIssueDate(next);
    if (keep !== null && keep >= 0 && next) setDueDate(addDays(next, keep));
  }

  const showProblems = Boolean(state?.error);

  const newCustomerPanel = newCustomerOpen
    ? {
        title: "New customer",
        onClose: () => setNewCustomerOpen(false),
        content: (
          <CustomerForm
            currencies={fx ? { base: fx.base, foreign: fx.foreign } : undefined}
            onCancel={() => setNewCustomerOpen(false)}
            onCreated={(c) => {
              setAddedCustomers((list) => [...list, c]);
              setCustomerId(String(c.id));
              setJustAdded(c.name);
              setNewCustomerOpen(false);
            }}
          />
        ),
      }
    : null;

  return (
    <WithSidePanel
      mainTitle={invoiceId ? "Invoice" : "New invoice"}
      panel={newCustomerPanel}
      returnFocus={newCustomerButton}
    >
      <form onSubmit={submitWithoutReset(action)} className="space-y-6">
        <input type="hidden" name="payload" value={payload} />
        {modal && <input type="hidden" name="from" value="modal" />}
        <FormError state={state} />

        <section>
          <BoxTitle>{isRecurring ? "Schedule details" : isCredit ? "Credit note details" : "Invoice details"}</BoxTitle>
          <div className="grid grid-cols-1 gap-4 rounded-[10px] border border-slate-300 bg-white p-4 sm:grid-cols-6">
            {isRecurring && (
              <div className="sm:col-span-6">
                <label className={label} htmlFor={`${formId}-name`}>
                  Schedule name
                </label>
                <input
                  id={`${formId}-name`}
                  required
                  maxLength={200}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Monthly maintenance contract"
                  className={input}
                />
              </div>
            )}
            <div className="sm:col-span-3">
              <label className={label} htmlFor={`${formId}-customer`}>
                Customer
              </label>
              <select
                id={`${formId}-customer`}
                required
                value={customerId}
                disabled={creditedInvoice !== null}
                onChange={(e) => {
                  setCustomerId(e.target.value);
                  setJustAdded("");
                }}
                className={input}
              >
                <option value="">Select customer…</option>
                {customerOptions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              {mode === "invoice" && (
                <div className="mt-1 flex flex-wrap items-baseline gap-x-3">
                  {/* Opens the customer form beside the invoice; the invoice stays as typed. */}
                  <button
                    ref={newCustomerButton}
                    type="button"
                    aria-expanded={newCustomerOpen}
                    onClick={() => setNewCustomerOpen(true)}
                    className="cursor-pointer text-xs text-slate-500 underline hover:text-slate-900"
                  >
                    + New customer
                  </button>
                  <span role="status" className="text-xs text-emerald-700">
                    {justAdded && `${justAdded} added and selected.`}
                  </span>
                </div>
              )}
            </div>
            <div className="sm:col-span-3">
              <label className={label} htmlFor={`${formId}-ref`}>
                {isCredit ? "Reference" : "Reference / PO number"}
              </label>
              <input
                id={`${formId}-ref`}
                maxLength={100}
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder={isCredit ? "Optional, e.g. return authorisation" : "Optional"}
                className={input}
              />
            </div>
            {isCredit && (
              <div className="sm:col-span-3">
                <span className={label}>Credits invoice</span>
                {creditedInvoice ? (
                  <p className="py-2 text-sm text-slate-900">
                    <Link href={`/invoices/${creditedInvoice.id}`} className="font-medium underline">
                      {creditedInvoice.label}
                    </Link>{" "}
                    <span className="text-slate-500">
                      · up to {inCurrency(creditedInvoice.room, currency)} can still be credited
                    </span>
                  </p>
                ) : (
                  <p className="py-2 text-sm text-slate-500">
                    None: the whole amount becomes customer credit. To credit an invoice (or return goods), start from the
                    invoice.
                  </p>
                )}
              </div>
            )}
            <div className={isCredit ? "sm:col-span-3" : "sm:col-span-2"}>
              <label className={label} htmlFor={`${formId}-issue`}>
                {isRecurring ? "First invoice on" : isCredit ? "Credit note date" : "Issue date"}
              </label>
              <input
                id={`${formId}-issue`}
                type="date"
                required
                disabled={recurring?.locked}
                min={creditedInvoice?.issueDate}
                value={issueDate}
                onChange={(e) => changeIssueDate(e.target.value)}
                aria-invalid={issueTooEarly || undefined}
                aria-describedby={issueTooEarly ? `${formId}-issue-error` : undefined}
                className={input}
              />
              {issueTooEarly && (
                <p id={`${formId}-issue-error`} className="mt-1 text-xs text-red-700">Before {creditedInvoice.label} was issued</p>
              )}
            </div>
            {isRecurring && (
              <>
                <div className="sm:col-span-2">
                  <label className={label} htmlFor={`${formId}-every`}>
                    Repeat every
                  </label>
                  <div className="flex gap-2">
                    <input
                      id={`${formId}-every`}
                      inputMode="numeric"
                      required
                      disabled={recurring?.locked}
                      value={intervalCount}
                      onChange={(e) => setIntervalCount(e.target.value)}
                      className={`${input} w-16 text-right tabular-nums`}
                      aria-label="Repeat every (number)"
                    />
                    <select
                      aria-label="Repeat every (period)"
                      disabled={recurring?.locked}
                      value={frequency}
                      onChange={(e) => setFrequency(e.target.value as RecurringFrequencyOption)}
                      className={input}
                    >
                      {FREQUENCIES.map((f) => (
                        <option key={f.value} value={f.value}>
                          {intervalCount === "1" ? f.one : f.many}
                        </option>
                      ))}
                    </select>
                  </div>
                  {recurring?.locked && (
                    <p className="mt-1 text-xs text-slate-500">Fixed once invoices have been created.</p>
                  )}
                </div>
                <div className="sm:col-span-2">
                  <label className={label} htmlFor={`${formId}-end`}>
                    End date
                  </label>
                  <input
                    id={`${formId}-end`}
                    type="date"
                    min={issueDate}
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    aria-invalid={(endDate !== "" && endDate < issueDate) || undefined}
                    aria-describedby={`${formId}-end-hint`}
                    className={input}
                  />
                  <p id={`${formId}-end-hint`} className="mt-1 text-xs text-slate-500">Optional. Leave blank to repeat until stopped.</p>
                </div>
              </>
            )}
            {mode !== "credit-note" && (
              <div className="sm:col-span-2">
                <label className={label} htmlFor={`${formId}-terms`}>
                  Terms
                </label>
                <select
                  id={`${formId}-terms`}
                  value={TERMS.some((t) => t.days === terms) ? String(terms) : "custom"}
                  onChange={(e) => {
                    if (e.target.value === "custom") return;
                    if (isRecurring) setDueDays(e.target.value);
                    else setDueDate(addDays(issueDate, Number(e.target.value)));
                  }}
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
            )}
            {isRecurring && (
              <div className="sm:col-span-2">
                <label className={label} htmlFor={`${formId}-duedays`}>
                  Days until due
                </label>
                <input
                  id={`${formId}-duedays`}
                  inputMode="numeric"
                  required
                  value={dueDays}
                  onChange={(e) => setDueDays(e.target.value)}
                  className={`${input} text-right tabular-nums`}
                />
              </div>
            )}
            {mode === "invoice" && (
              <div className="sm:col-span-2">
                <label className={label} htmlFor={`${formId}-due`}>
                  Due date
                </label>
                <input
                  id={`${formId}-due`}
                  type="date"
                  required
                  min={issueDate}
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  aria-invalid={dueTooEarly || undefined}
                  aria-describedby={dueTooEarly ? `${formId}-due-error` : undefined}
                  className={input}
                />
                {dueTooEarly && (
                  <p id={`${formId}-due-error`} className="mt-1 text-xs text-red-700">Due date is before the issue date</p>
                )}
              </div>
            )}
            {locations.length > 0 && (!isCredit || creditedInvoice) && (
              <div className="sm:col-span-2">
                <label className={label} htmlFor={`${formId}-loc`}>
                  {isCredit ? "Return to" : "Ship from"}
                </label>
                <select
                  id={`${formId}-loc`}
                  required={shipsStock}
                  value={locationId}
                  onChange={(e) => setLocationId(e.target.value)}
                  aria-invalid={(shipsStock && !locationId) || undefined}
                  className={input}
                >
                  <option value="">Select location…</option>
                  {locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.name}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-slate-500">
                  {isCredit
                    ? "Lines ticked Return put the goods back here, at the cost they left at."
                    : isRecurring
                      ? "Stock is checked when you issue each draft."
                      : "Stocked items are taken from here when the invoice is issued."}
                </p>
              </div>
            )}
            {currency && fx && !isRecurring && (
              <RateField
                id={`${formId}-rate`}
                className="sm:col-span-2"
                fx={fx}
                currency={currency}
                date={issueDate}
                value={rateText}
                onChange={setRateText}
                amount={totals.total}
                fixed={fixedRate}
              />
            )}
            {currency && isRecurring && (
              <p className="text-xs text-slate-500 sm:col-span-6">
                This customer is invoiced in {currency}. Each draft takes the rate table&apos;s rate when you issue it.
              </p>
            )}
          </div>
        </section>
        <section>
          <BoxTitle>Line items</BoxTitle>
          <div className="overflow-x-auto rounded-[10px] border border-slate-300 bg-white">
            <table className="w-full min-w-[920px]">
              <thead className="bg-slate-50">
                <tr className="text-left text-[13px] font-medium text-slate-600">
                  <th className="px-3 py-2">Description</th>
                  <th className="w-24 px-3 py-2 text-right">Qty</th>
                  <th className="w-32 px-3 py-2 text-right">Unit price{currency ? ` (${currency})` : ""}</th>
                  <th className="w-40 px-3 py-2">Tax</th>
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
                        {items.length > 0 ? (
                          <LineItemBox
                            label={`Line ${i + 1} description`}
                            describedBy={problem ? `${formId}-line-${l.key}-problem` : undefined}
                            value={l.description}
                            itemId={l.itemId}
                            items={items}
                            // Clearing the box also drops the catalog link.
                            onType={(text) => update(l.key, { description: text, ...(text.trim() ? {} : { itemId: "" }) })}
                            onPick={(itemId) => pickItem(l.key, itemId)}
                            onUnlink={() => update(l.key, { itemId: "" })}
                          />
                        ) : (
                          <input
                            aria-label={`Line ${i + 1} description`}
                            aria-describedby={problem ? `${formId}-line-${l.key}-problem` : undefined}
                            value={l.description}
                            maxLength={500}
                            onChange={(e) => update(l.key, { description: e.target.value })}
                            placeholder="Product or service"
                            className={input}
                          />
                        )}
                        {problem && <p id={`${formId}-line-${l.key}-problem`} className="mt-1 text-xs text-red-700">{problem}</p>}
                      </td>
                      {(
                        [
                          ["quantity", "1"],
                          ["unitPrice", "0.00"],
                        ] as const
                      ).map(([field, placeholder]) => {
                        const value = l[field];
                        const bad = value.trim() !== "" && parseQuantityLike(value) === null;
                        return (
                          <td key={field} className="px-3 py-2">
                            <input
                              aria-label={`Line ${i + 1} ${field === "unitPrice" ? "unit price" : "quantity"}`}
                              inputMode="decimal"
                              autoComplete="off"
                              value={value}
                              placeholder={placeholder}
                              onChange={(e) => update(l.key, { [field]: e.target.value })}
                              aria-invalid={bad || undefined}
                              className={`${input} text-right tabular-nums`}
                            />
                            {field === "quantity" && mode === "invoice" && (
                              <StockHint item={itemsById.get(l.itemId)} quantity={l.quantity} locationId={locationId} />
                            )}
                            {field === "quantity" && canReturn(l) && (
                              <>
                                <label className="mt-1.5 flex items-center justify-end gap-1.5 whitespace-nowrap text-xs text-slate-600">
                                  <input
                                    type="checkbox"
                                    checked={l.returnToStock}
                                    onChange={(e) => update(l.key, { returnToStock: e.target.checked })}
                                    aria-label={`Line ${i + 1} return to stock`}
                                  />
                                  Return
                                </label>
                                <p className="whitespace-nowrap text-right text-xs text-slate-400">
                                  up to {editable(money(creditedInvoice?.returnable[Number(l.itemId)] ?? 0).toFixed(4))}
                                </p>
                              </>
                            )}
                          </td>
                        );
                      })}
                      <td className="px-3 py-2">
                        <TaxSelect
                          codes={taxCodes}
                          value={l}
                          onChange={(tax) => update(l.key, tax)}
                          ariaLabel={`Line ${i + 1} tax`}
                        />
                      </td>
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
              {taxCodes.length === 0 && (
                <p className="mt-1 px-2 text-xs text-slate-500">
                  To charge tax, add your tax codes in{" "}
                  <Link href="/settings/tax-codes" className="underline">
                    Settings → Tax codes
                  </Link>
                  .
                </p>
              )}
            </div>
          </div>
        </section>

        {/* The notes box and the totals box sit side by side at the same height; the label sits above both. */}
        <div className="grid sm:grid-cols-[1fr_18rem] sm:grid-rows-[auto_1fr] sm:gap-x-6">
          <label className={label} htmlFor={`${formId}-notes`}>
            Notes for the customer
          </label>
          <textarea
            id={`${formId}-notes`}
            rows={3}
            maxLength={2000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={
              isCredit ? "Reason for the credit… (optional)" : "Payment instructions, thank-you note… (optional)"
            }
            className={`${input} sm:col-start-1 sm:row-start-2 sm:h-full sm:self-stretch`}
          />
          {/* Titled like the notes beside it, on the same line. */}
          <p className={`${label} mt-6 sm:col-start-2 sm:row-start-1 sm:mt-0`}>Totals</p>
          <dl className="space-y-1 rounded-[10px] border border-slate-300 bg-white p-4 text-sm sm:col-start-2 sm:row-start-2">
            <div className="flex justify-between">
              <dt className="text-slate-500">Subtotal</dt>
              <dd className="tabular-nums">{formatMoney(totals.subtotal)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Tax</dt>
              <dd className="tabular-nums">{formatMoney(totals.taxTotal)}</dd>
            </div>
            <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-semibold">
              <dt>Total{currency ? ` (${currency})` : ""}</dt>
              <dd className="tabular-nums">{formatMoney(totals.total)}</dd>
            </div>
            {currency && fx && rate.rate && totals.total.gt(0) && (
              <div className="flex justify-between text-xs text-slate-500">
                <dt>
                  In {fx.base} at {formatRate(rate.rate)}
                </dt>
                <dd className="tabular-nums">{formatMoney(toBase(totals.total, rate.rate))}</dd>
              </div>
            )}
          </dl>
        </div>

        {overRoom && creditedInvoice && (
          <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
            The total is more than the {inCurrency(creditedInvoice.room, currency)} that can still be credited on{" "}
            {creditedInvoice.label}.
          </p>
        )}

        {isRecurring ? (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="text-sm text-slate-500">
              Each run creates a draft invoice dated on the run date, for you to review and issue. Nothing is posted until
              you issue it.
            </p>
            <div className="flex gap-2">
              {modal && (
                <button type="button" onClick={modal.close} className={btn.secondary}>
                  Cancel
                </button>
              )}
              <button type="submit" disabled={!canSave || pending} className={btn.primary}>
                {pending ? "Saving…" : "Save schedule"}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="text-sm text-slate-500">
              {!canIssue
                ? "Set the Accounts Receivable account in Invoice settings before issuing. You can still save drafts."
                : isCredit
                  ? "Drafts can be edited any time. Issuing assigns the credit note number and posts it to the ledger."
                  : "Drafts can be edited any time. Issuing assigns the invoice number and posts it to the ledger."}
            </p>
            <div className="flex gap-2">
              {modal && (
                <button type="button" onClick={modal.close} className={btn.secondary}>
                  Cancel
                </button>
              )}
              <button type="submit" name="intent" value="draft" disabled={!canSave || pending} className={btn.secondary}>
                Save draft
              </button>
              <button
                type="submit"
                name="intent"
                value="issue"
                disabled={!issueReady || pending}
                className={btn.primary}
                title={`Assign the ${isCredit ? "credit note" : "invoice"} number and post it. Issued documents cannot be edited.`}
                onClick={(e) => {
                  const what = isCredit ? "credit note" : "invoice";
                  if (
                    !window.confirm(
                      `Issue this ${what}? It gets a number, is posted to the ledger and can no longer be edited.`,
                    )
                  )
                    e.preventDefault();
                }}
              >
                {pending ? "Saving…" : "Save & issue"}
              </button>
            </div>
          </div>
        )}
      </form>
    </WithSidePanel>
  );
}

/** "8 in stock" under the quantity of a stocked line, red when the line asks for more. */
function StockHint({ item, quantity, locationId }: { item?: CatalogItemOption; quantity: string; locationId: string }) {
  if (!item?.stock) return null;
  if (!locationId) return <p className="mt-1 text-right text-xs text-neutral-500">Choose ship-from</p>;
  const available = money(item.stock[Number(locationId)] ?? 0);
  const wanted = parseQuantityLike(quantity);
  const short = wanted !== null && wanted.gt(available);
  return (
    <p className={`mt-1 text-right text-xs ${short ? "text-red-700" : "text-neutral-500"}`}>
      {editable(available.toFixed(4))} in stock
    </p>
  );
}
