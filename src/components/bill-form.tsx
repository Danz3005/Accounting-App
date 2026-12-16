"use client";

import Link from "next/link";
import { useActionState, useId, useRef, useState } from "react";
import { saveBillAction } from "@/app/actions/purchasing";
import { saveSupplierCreditAction } from "@/app/actions/supplier-credits";
import { invoiceTotals, lineAmounts, parseQuantityLike } from "@/lib/invoicing/calc";
import { formatRate, toBase } from "@/lib/currency/convert";
import { formatMoney, inCurrency, money } from "@/lib/money";
import { FormError, submitWithoutReset } from "./action-form";
import { effectiveRate, RateField, type FxData } from "./rate-field";
import { WithSidePanel } from "./side-panel";
import type { StockItemOption } from "./stock-lines";
import { SupplierForm } from "./supplier-form";
import { taxChoice, TaxSelect, type TaxCodeOption } from "./tax-select";
import { btn, input, label, BoxTitle, Notice } from "./ui";
import { ModalCancel, ModalFromField } from "@/components/route-modal";

export interface BillSupplierOption {
  id: number;
  name: string;
  paymentTermsDays: number;
  /** The supplier's currency; null or absent = the base currency. */
  currency?: string | null;
}

export interface BillAccountOption {
  id: number;
  code: string;
  name: string;
  type: string;
}

interface Line {
  key: number;
  description: string;
  accountId: string;
  quantity: string;
  unitPrice: string;
  /** The rate the totals are computed with: the tax code's, or a bare rate from before tax codes. */
  taxRate: string;
  taxCodeId: string;
  /** Supplier credit notes: the goods on this line leave stock, and which item they are. */
  returnFromStock: boolean;
  itemId: string;
}

export interface BillFormInitial {
  supplierId: number | null;
  billDate: string;
  dueDate: string;
  supplierReference: string;
  notes: string;
  /** Foreign-currency suppliers: the rate saved on the draft (blank = the rate table's when posted). */
  exchangeRate?: string | null;
  /** Supplier credit notes: where returned goods leave stock from. */
  locationId?: number | null;
  lines: Array<{
    description: string;
    /** Null on a returned line (it is always the inventory account). */
    accountId: number | null;
    quantity: string;
    unitPrice: string;
    taxRate: string;
    taxCodeId?: number | null;
    itemId?: number | null;
    returnFromStock?: boolean;
  }>;
}

/** The posted bill a supplier credit note corrects. */
export interface CreditedBill {
  id: number;
  label: string;
  billDate: string;
  /** How much more can be credited on it, in the bill's currency. */
  room: string;
  /** The bill's booked rate: the credit note is booked at it (null for base-currency bills). */
  exchangeRate: string | null;
}

let nextKey = 1;

/** Shows a stored number without needless zeros: "2.5000" -> "2.5". */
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

const isBlank = (l: Line) => !l.description.trim() && !l.quantity.trim() && !l.unitPrice.trim();

/**
 * A supplier bill: header, expense lines with tax, totals. Saves as draft or
 * posts. With mode "credit" it is a supplier credit note (no due date,
 * optionally crediting a posted bill); `billId` is then the credit note's id
 * and `initial.billDate` its date. With Inventory on (`stockItems` and
 * `locations` given) a credit note line can be ticked "Return from stock":
 * it then names a stocked item instead of an account, and carries no tax.
 */
export function BillForm({
  mode = "bill",
  suppliers,
  accounts,
  taxCodes = [],
  stockItems = [],
  locations = [],
  billId = null,
  creditedBill = null,
  initial,
  defaultDate,
  canPost,
  fx,
}: {
  mode?: "bill" | "credit";
  /** Credit notes only: the bill being credited. Fixes the supplier and the rate. */
  creditedBill?: CreditedBill | null;
  suppliers: BillSupplierOption[];
  /** Accounts a bill line may be debited to (expense and asset accounts). */
  accounts: BillAccountOption[];
  /** The company's tax codes, picked on each line. */
  taxCodes?: TaxCodeOption[];
  /** Credit notes with Inventory on: the stocked items that can be sent back, and where from. */
  stockItems?: StockItemOption[];
  locations?: Array<{ id: number; name: string }>;
  billId?: number | null;
  initial?: BillFormInitial;
  defaultDate: string;
  /** False when no Accounts Payable account is set. */
  canPost: boolean;
  /** Given for companies that use a foreign currency. */
  fx?: FxData;
}) {
  const formId = useId();
  const isCredit = mode === "credit";
  const [state, action, pending] = useActionState((isCredit ? saveSupplierCreditAction : saveBillAction).bind(null, billId), null);
  const blankLine = (): Line => ({
    key: nextKey++,
    description: "",
    accountId: "",
    quantity: "1",
    unitPrice: "",
    taxRate: "",
    taxCodeId: "",
    returnFromStock: false,
    itemId: "",
  });
  // Goods can be returned from stock on a credit note, with Inventory on.
  const canReturnStock = isCredit && stockItems.length > 0 && locations.length > 0;
  const stockItemsById = new Map(stockItems.map((it) => [String(it.id), it]));
  // "+ New supplier" opens the supplier form beside this one; a supplier saved there joins the list
  // (until the refreshed page lists them) and is selected.
  const [newSupplierOpen, setNewSupplierOpen] = useState(false);
  const [addedSuppliers, setAddedSuppliers] = useState<BillSupplierOption[]>([]);
  const [justAdded, setJustAdded] = useState("");
  const newSupplierButton = useRef<HTMLButtonElement>(null);
  const extraSuppliers = addedSuppliers.filter((a) => !suppliers.some((s) => s.id === a.id));
  const supplierOptions = extraSuppliers.length
    ? [...suppliers, ...extraSuppliers].sort((a, b) => a.name.localeCompare(b.name))
    : suppliers;
  const termsOf = (id: string) => supplierOptions.find((s) => String(s.id) === id)?.paymentTermsDays ?? 30;

  const [supplierId, setSupplierId] = useState(initial?.supplierId ? String(initial.supplierId) : "");
  const [billDate, setBillDate] = useState(initial?.billDate ?? defaultDate);
  const [dueDate, setDueDate] = useState(
    initial?.dueDate || addDays(initial?.billDate || defaultDate, termsOf(initial?.supplierId ? String(initial.supplierId) : "")),
  );
  const [supplierReference, setSupplierReference] = useState(initial?.supplierReference ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [rateText, setRateText] = useState(initial?.exchangeRate ? formatRate(initial.exchangeRate) : "");
  const [locationId, setLocationId] = useState(String(initial?.locationId ?? (locations.length === 1 ? locations[0].id : "")));
  // The bill is in its supplier's currency (null = base).
  const currency = supplierOptions.find((s) => String(s.id) === supplierId)?.currency ?? null;
  // A credit note on a bill is booked at the bill's rate.
  const fixedRate =
    currency && creditedBill?.exchangeRate ? { rate: creditedBill.exchangeRate, why: `the rate of ${creditedBill.label}` } : undefined;
  const rate = fixedRate ? { rate: fixedRate.rate, invalid: false, fromTable: false } : effectiveRate(fx, currency, billDate, rateText);
  const [lines, setLines] = useState<Line[]>(() =>
    initial?.lines.length
      ? initial.lines.map((l) => ({
          key: nextKey++,
          description: l.description,
          // A returned line's account is the inventory account, which is not one to pick.
          accountId: l.returnFromStock || !l.accountId ? "" : String(l.accountId),
          quantity: editable(l.quantity),
          unitPrice: editable(l.unitPrice, 2),
          ...taxChoice(taxCodes, l),
          returnFromStock: Boolean(l.returnFromStock),
          itemId: l.itemId ? String(l.itemId) : "",
        }))
      : [blankLine()],
  );

  const returning = (l: Line) => canReturnStock && l.returnFromStock;
  const sent = lines.map((l, i) => ({ l, i })).filter(({ l }) => !isBlank(l));
  const returnsStock = sent.some(({ l }) => returning(l));
  const computed = lines.map((l) => {
    if (isBlank(l)) return { problem: null, amount: null, taxAmount: null };
    const quantity = l.quantity.trim() === "" ? money(1) : parseQuantityLike(l.quantity);
    const unitPrice = parseQuantityLike(l.unitPrice);
    // A returned line carries no tax.
    const taxRate = returning(l) || l.taxRate.trim() === "" ? money(0) : parseQuantityLike(l.taxRate);
    let problem: string | null = null;
    if (returning(l) && !l.itemId) problem = "Choose the item being returned";
    else if (!l.description.trim()) problem = "Enter a description";
    else if (!quantity || quantity.lte(0)) problem = "Enter a quantity above zero";
    else if (!unitPrice) problem = "Enter a price";
    else if (!taxRate || taxRate.gt(100)) problem = "Tax rate must be 0–100%";
    else if (!returning(l) && !l.accountId) problem = "Choose an account";
    if (!quantity || !unitPrice || !taxRate || taxRate.gt(100)) return { problem, amount: null, taxAmount: null };
    return { problem, ...lineAmounts(quantity, unitPrice, taxRate) };
  });
  const totals = invoiceTotals(
    computed.filter((c) => c.amount !== null).map((c) => ({ amount: c.amount!, taxAmount: c.taxAmount! })),
  );

  const dueTooEarly = dueDate !== "" && billDate !== "" && dueDate < billDate;
  const serverLineErrors: Record<number, string> = {};
  for (const [k, msg] of Object.entries(state?.lineErrors ?? {})) {
    if (sent[Number(k)]) serverLineErrors[sent[Number(k)].i] = msg;
  }

  const tooEarly = creditedBill !== null && billDate !== "" && billDate < creditedBill.billDate;
  const headerOk = isCredit
    ? supplierId !== "" && billDate !== "" && !tooEarly && (!returnsStock || locationId !== "")
    : supplierId !== "" && billDate !== "" && dueDate !== "" && dueDate >= billDate;
  const linesOk = sent.length > 0 && computed.every((c) => c.problem === null);
  const overRoom = creditedBill !== null && totals.total.gt(creditedBill.room);
  const canSave = headerOk && linesOk && !rate.invalid && !overRoom;
  // A foreign bill needs a rate to be posted (typed, or in the rate table).
  const postReady = canSave && totals.total.gt(0) && canPost && (!currency || rate.rate !== null);

  const payload = JSON.stringify({
    supplierId: Number(supplierId) || null,
    ...(isCredit
      ? { billId: creditedBill?.id ?? null, creditDate: billDate, locationId: returnsStock ? Number(locationId) || null : null }
      : { billDate, dueDate }),
    supplierReference,
    notes,
    exchangeRate: currency && !fixedRate ? rateText : null,
    lines: sent.map(({ l }) =>
      returning(l)
        ? {
            description: l.description,
            accountId: null,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            taxRate: "",
            taxCodeId: null,
            itemId: Number(l.itemId) || null,
            returnFromStock: true,
          }
        : {
            description: l.description,
            accountId: Number(l.accountId) || null,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            taxRate: l.taxRate,
            taxCodeId: Number(l.taxCodeId) || null,
          },
    ),
  });

  function update(key: number, patch: Partial<Line>) {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  /** Picking the item names the line and, in the base currency, proposes its average cost as the price. */
  function pickItem(l: Line, next: string) {
    const item = stockItemsById.get(next);
    const named = l.description.trim() === "" || l.description === stockItemsById.get(l.itemId)?.name;
    update(l.key, {
      itemId: next,
      description: item && named ? item.name : l.description,
      unitPrice: item?.averageCost && !currency && l.unitPrice.trim() === "" ? editable(item.averageCost, 2) : l.unitPrice,
    });
  }

  function changeSupplier(next: string) {
    setSupplierId(next);
    // The supplier's payment terms set the due date.
    if (billDate && next) setDueDate(addDays(billDate, termsOf(next)));
  }

  function changeBillDate(next: string) {
    if (isCredit) return setBillDate(next);
    const keep = daysBetween(billDate, dueDate);
    setBillDate(next);
    if (keep !== null && keep >= 0 && next) setDueDate(addDays(next, keep));
  }

  const showProblems = Boolean(state?.error);
  const groups = [
    { label: "Expenses", list: accounts.filter((a) => a.type === "expense") },
    { label: "Assets", list: accounts.filter((a) => a.type === "asset") },
    { label: "Liabilities", list: accounts.filter((a) => a.type === "liability") },
  ].filter((g) => g.list.length > 0);
  const terms = daysBetween(billDate, dueDate);
  const what = isCredit ? "credit note" : "bill";

  const newSupplierPanel = newSupplierOpen
    ? {
        title: "New supplier",
        onClose: () => setNewSupplierOpen(false),
        content: (
          <SupplierForm
            currencies={fx ? { base: fx.base, foreign: fx.foreign } : undefined}
            onCancel={() => setNewSupplierOpen(false)}
            onCreated={(s) => {
              setAddedSuppliers((list) => [...list, s]);
              setSupplierId(String(s.id));
              // Their payment terms set the due date, as when picking a supplier.
              if (billDate) setDueDate(addDays(billDate, s.paymentTermsDays));
              setJustAdded(s.name);
              setNewSupplierOpen(false);
            }}
          />
        ),
      }
    : null;

  return (
    <WithSidePanel mainTitle={billId ? "Bill" : "New bill"} panel={newSupplierPanel} returnFocus={newSupplierButton}>
      <form onSubmit={submitWithoutReset(action)} className="space-y-6">
        <ModalFromField />
        <input type="hidden" name="payload" value={payload} />
        <FormError state={state} />

        <section>
          <BoxTitle>{isCredit ? "Credit note details" : "Bill details"}</BoxTitle>
          <div className="grid grid-cols-1 gap-4 rounded-[10px] border border-slate-300 bg-white p-4 sm:grid-cols-6">
            <div className="sm:col-span-3">
              <label className={label} htmlFor={`${formId}-supplier`}>Supplier</label>
              <select
                id={`${formId}-supplier`}
                required
                disabled={creditedBill !== null}
                value={supplierId}
                onChange={(e) => {
                  changeSupplier(e.target.value);
                  setJustAdded("");
                }}
                className={input}
              >
                <option value="">Select supplier…</option>
                {supplierOptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              {!isCredit && (
                <div className="mt-1 flex flex-wrap items-baseline gap-x-3">
                  {/* Opens the supplier form beside the bill; the bill stays as typed. */}
                  <button
                    ref={newSupplierButton}
                    type="button"
                    aria-expanded={newSupplierOpen}
                    onClick={() => setNewSupplierOpen(true)}
                    className="cursor-pointer text-xs text-slate-500 underline hover:text-slate-900"
                  >
                    + New supplier
                  </button>
                  <span role="status" className="text-xs text-emerald-700">
                    {justAdded && `${justAdded} added and selected.`}
                  </span>
                </div>
              )}
            </div>
            <div className="sm:col-span-3">
              <label className={label} htmlFor={`${formId}-ref`}>
                {isCredit ? "Supplier's credit note number" : "Supplier's invoice number"}
              </label>
              <input
                id={`${formId}-ref`}
                maxLength={100}
                value={supplierReference}
                onChange={(e) => setSupplierReference(e.target.value)}
                placeholder={isCredit ? "As printed on their credit note" : "As printed on their invoice"}
                className={input}
              />
            </div>
            {isCredit && (
              <div className="sm:col-span-6">
                <div className={label}>Bill credited</div>
                {creditedBill ? (
                  <p className="text-sm text-slate-700">
                    <Link href={`/bills/${creditedBill.id}`} className="font-medium underline">
                      {creditedBill.label}
                    </Link>{" "}
                    · up to {inCurrency(creditedBill.room, currency)} can still be credited. It reduces what is owed on the
                    bill; anything above the bill&apos;s balance becomes supplier credit.
                  </p>
                ) : (
                  <p className="text-sm text-slate-600">
                    None: the whole amount becomes supplier credit, to apply to bills or get refunded. To credit one bill,
                    open the bill and choose Credit note.
                  </p>
                )}
              </div>
            )}
            <div className={isCredit ? "sm:col-span-3" : "sm:col-span-2"}>
              <label className={label} htmlFor={`${formId}-date`}>{isCredit ? "Credit note date" : "Bill date"}</label>
              <input
                id={`${formId}-date`}
                type="date"
                required
                min={creditedBill?.billDate}
                value={billDate}
                onChange={(e) => changeBillDate(e.target.value)}
                aria-invalid={tooEarly || undefined}
                aria-describedby={tooEarly ? `${formId}-date-error` : undefined}
                className={input}
              />
              {tooEarly && creditedBill && (
                <p id={`${formId}-date-error`} className="mt-1 text-xs text-red-700">
                  Before the date of {creditedBill.label}
                </p>
              )}
            </div>
            {!isCredit && (
              <div className="sm:col-span-2">
                <label className={label} htmlFor={`${formId}-due`}>Due date</label>
                <input
                  id={`${formId}-due`}
                  type="date"
                  required
                  min={billDate}
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  aria-invalid={dueTooEarly || undefined}
                  aria-describedby={dueTooEarly ? `${formId}-due-error` : undefined}
                  className={input}
                />
                {dueTooEarly ? (
                  <p id={`${formId}-due-error`} className="mt-1 text-xs text-red-700">Due date is before the bill date</p>
                ) : (
                  terms !== null && (
                    <p className="mt-1 text-xs text-slate-500">{terms === 0 ? "Due on receipt" : `Net ${terms}`}</p>
                  )
                )}
              </div>
            )}
            {returnsStock && (
              <div className="sm:col-span-3">
                <label className={label} htmlFor={`${formId}-loc`}>Leaves from</label>
                <select
                  id={`${formId}-loc`}
                  required
                  value={locationId}
                  onChange={(e) => setLocationId(e.target.value)}
                  aria-invalid={!locationId || undefined}
                  className={input}
                >
                  <option value="">Select location…</option>
                  {locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.name}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-slate-500">Returned goods are taken out of stock here when the credit note is posted.</p>
              </div>
            )}
            <RateField
              id={`${formId}-rate`}
              className={isCredit ? "sm:col-span-3" : "sm:col-span-2"}
              fx={fx}
              currency={currency}
              date={billDate}
              value={rateText}
              onChange={setRateText}
              amount={totals.total}
              fixed={fixedRate}
            />
          </div>
        </section>

        <section>
          <BoxTitle>Line items</BoxTitle>
          <div className="overflow-x-auto rounded-[10px] border border-slate-300 bg-white">
            <table className="w-full min-w-[920px]">
              <thead className="bg-slate-50">
                <tr className="text-left text-[13px] font-medium text-slate-600">
                  <th className="px-3 py-2">Description</th>
                  <th className="w-56 px-3 py-2">{canReturnStock ? "Account or item" : "Account"}</th>
                  <th className="w-24 px-3 py-2 text-right">Qty</th>
                  <th className="w-32 px-3 py-2 text-right">Unit price{currency ? ` (${currency})` : ""}</th>
                  <th className="w-40 px-3 py-2">Tax</th>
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
                          aria-describedby={problem ? `${formId}-line-${l.key}-problem` : undefined}
                          value={l.description}
                          maxLength={500}
                          onChange={(e) => update(l.key, { description: e.target.value })}
                          placeholder={isCredit ? "What is credited" : "What was bought"}
                          className={input}
                        />
                        {problem && <p id={`${formId}-line-${l.key}-problem`} className="mt-1 text-xs text-red-700">{problem}</p>}
                        {canReturnStock && (
                          <label className="mt-1.5 flex w-fit items-center gap-1.5 text-xs text-slate-600">
                            <input
                              type="checkbox"
                              checked={l.returnFromStock}
                              onChange={(e) =>
                                update(
                                  l.key,
                                  e.target.checked
                                    ? { returnFromStock: true, taxRate: "", taxCodeId: "" }
                                    : { returnFromStock: false, itemId: "" },
                                )
                              }
                              aria-label={`Line ${i + 1} return from stock`}
                            />
                            Return from stock
                          </label>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {returning(l) ? (
                          <>
                            <select
                              aria-label={`Line ${i + 1} item`}
                              value={l.itemId}
                              onChange={(e) => pickItem(l, e.target.value)}
                              className={input}
                            >
                              <option value="">Select item…</option>
                              {stockItems.map((it) => (
                                <option key={it.id} value={it.id}>
                                  {it.sku ? `${it.sku} · ` : ""}
                                  {it.name}
                                </option>
                              ))}
                            </select>
                            <p className="mt-1 text-xs text-slate-500">Leaves Inventory at its average cost</p>
                          </>
                        ) : (
                          <select
                            aria-label={`Line ${i + 1} account`}
                            value={l.accountId}
                            onChange={(e) => update(l.key, { accountId: e.target.value })}
                            className={input}
                          >
                            <option value="">Select…</option>
                            {groups.map((g) => (
                              <optgroup key={g.label} label={g.label}>
                                {g.list.map((a) => (
                                  <option key={a.id} value={a.id}>
                                    {a.code} · {a.name}
                                  </option>
                                ))}
                              </optgroup>
                            ))}
                          </select>
                        )}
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
                            {field === "quantity" && returning(l) && (
                              <ReturnStockHint item={stockItemsById.get(l.itemId)} quantity={value} locationId={locationId} />
                            )}
                          </td>
                        );
                      })}
                      <td className="px-3 py-2">
                        {returning(l) ? (
                          <p className="pt-2 text-sm text-slate-500">No tax</p>
                        ) : (
                          <TaxSelect
                            codes={taxCodes}
                            value={l}
                            onChange={(tax) => update(l.key, tax)}
                            ariaLabel={`Line ${i + 1} tax`}
                          />
                        )}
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
              {canReturnStock && (
                <p className="mt-1 px-2 text-xs text-slate-500">
                  Tick Return from stock for goods sent back to the supplier: they leave stock when the credit note is
                  posted. A returned line carries no tax; put tax the supplier gives back on a line of its own.
                </p>
              )}
              {taxCodes.length === 0 && (
                <p className="mt-1 px-2 text-xs text-slate-500">
                  {isCredit ? "To give back reclaimed tax" : "To reclaim tax"}, add your tax codes in{" "}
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
          <label className={label} htmlFor={`${formId}-notes`}>Notes</label>
          <textarea
            id={`${formId}-notes`}
            rows={3}
            maxLength={2000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Internal notes (optional)"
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
              <dt className="text-slate-500">{isCredit ? "Tax (reclaimed tax given back)" : "Tax (reclaimable)"}</dt>
              <dd className="tabular-nums">{formatMoney(totals.taxTotal)}</dd>
            </div>
            <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-semibold">
              <dt>
                {isCredit ? "Total credit" : "Total"}
                {currency ? ` (${currency})` : ""}
              </dt>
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

        {overRoom && creditedBill && (
          <Notice tone="warning">
            <span role="alert">
              The total is more than the {inCurrency(creditedBill.room, currency)} that can still be credited on{" "}
              {creditedBill.label}.
            </span>
          </Notice>
        )}

        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="text-sm text-slate-500">
            {!canPost
              ? "Set the Accounts Payable account in Bill settings before posting. You can still save drafts."
              : isCredit
                ? "Drafts can be edited any time. Posting assigns the credit note number and reduces what you owe in Accounts Payable."
                : "Drafts can be edited any time. Posting assigns the bill number and records what you owe in Accounts Payable."}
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
              disabled={!postReady || pending}
              className={btn.primary}
              onClick={(e) => {
                if (!window.confirm(`Post this ${what}? It gets a number, is posted to the ledger and can no longer be edited.`))
                  e.preventDefault();
              }}
            >
              {pending ? "Saving…" : "Save & post"}
            </button>
          </div>
        </div>
      </form>
    </WithSidePanel>
  );
}

/** "8 in stock" under the quantity of a returned line, red when the line sends back more than there is. */
function ReturnStockHint({ item, quantity, locationId }: { item?: StockItemOption; quantity: string; locationId: string }) {
  if (!item) return null;
  if (!locationId) return <p className="mt-1 text-right text-xs text-neutral-500">Choose a location</p>;
  const available = money(item.stock[Number(locationId)] ?? 0);
  const wanted = parseQuantityLike(quantity);
  const short = wanted !== null && wanted.gt(available);
  return (
    <p className={`mt-1 whitespace-nowrap text-right text-xs ${short ? "text-red-700" : "text-neutral-500"}`}>
      {editable(available.toFixed(4))} in stock
    </p>
  );
}
