"use client";

import { useId } from "react";
import { costIn } from "@/lib/inventory/costing";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { formatMoney, money } from "@/lib/money";
import { btn, input, BoxTitle } from "./ui";

export interface StockItemOption {
  id: number;
  name: string;
  sku: string | null;
  unit: string;
  /** Average unit cost, if the item has stock. */
  averageCost: string | null;
  /** Quantity on hand per location id. */
  stock: Record<number, string>;
}

export interface StockLine {
  key: number;
  itemId: string;
  quantity: string;
  unitCost: string;
}

let nextKey = 1;
export const blankStockLine = (): StockLine => ({ key: nextKey++, itemId: "", quantity: "", unitCost: "" });
export const isBlankStockLine = (l: StockLine) => !l.itemId && !l.quantity.trim() && !l.unitCost.trim();

/** Signed quantities for adjustments ("-2"), positive otherwise. */
export function parseLineQty(text: string, signed: boolean) {
  const t = text.trim();
  if (signed && t.startsWith("-")) {
    const q = parseQuantityLike(t.slice(1));
    return q && !q.isZero() ? q.neg() : null;
  }
  const q = parseQuantityLike(t.replace(/^\+/, ""));
  return q && !q.isZero() ? q : null;
}

const fmtQty = (s: string) => {
  const d = money(s);
  return d.toFixed(Math.max(0, d.decimalPlaces()));
};

/**
 * The item lines of a receipt, adjustment or transfer. Shows each item's
 * stock at the chosen location, and the line cost where it applies.
 */
export function StockLinesTable({
  items,
  lines,
  setLines,
  locationId,
  mode,
  lineErrors,
}: {
  items: StockItemOption[];
  lines: StockLine[];
  setLines: (fn: (ls: StockLine[]) => StockLine[]) => void;
  locationId: number | null;
  mode: "receipt" | "adjustment" | "transfer";
  lineErrors: Record<number, string>;
}) {
  const tableId = useId();
  const showCost = mode !== "transfer";
  const signed = mode === "adjustment";
  const byId = new Map(items.map((i) => [String(i.id), i]));
  const update = (key: number, patch: Partial<StockLine>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  return (
    <section>
      <BoxTitle>Items</BoxTitle>
      <div className="overflow-x-auto rounded-[10px] border border-slate-300 bg-white">
        <table className="w-full min-w-[720px]">
          <thead className="bg-slate-50">
            <tr className="text-left text-[13px] font-medium text-slate-600">
              <th className="px-3 py-2">Item</th>
              <th className="w-28 px-3 py-2 text-right">In stock</th>
              <th className="w-32 px-3 py-2 text-right">{signed ? "Change (+/−)" : "Quantity"}</th>
              {showCost && <th className="w-32 px-3 py-2 text-right">Unit cost</th>}
              {showCost && <th className="w-32 px-3 py-2 text-right">{signed ? "Value" : "Amount"}</th>}
              <th className="w-10 px-2 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l, i) => {
              const item = byId.get(l.itemId);
              const here = item && locationId ? (item.stock[locationId] ?? "0") : null;
              const qty = l.quantity.trim() ? parseLineQty(l.quantity, signed) : null;
              const badQty = l.quantity.trim() !== "" && !qty;
              const cost = l.unitCost.trim() ? parseQuantityLike(l.unitCost) : null;
              const badCost = l.unitCost.trim() !== "" && !cost;
              const removing = qty?.lt(0) ?? false;
              const avg = item?.averageCost ? money(item.averageCost) : null;
              const amount =
                qty && showCost
                  ? removing
                    ? avg
                      ? costIn(qty.neg(), avg).neg()
                      : null
                    : cost
                      ? costIn(qty, cost)
                      : avg
                        ? costIn(qty, avg)
                        : null
                  : null;
              const short = here !== null && qty && (mode === "transfer" || removing) && qty.abs().gt(here);
              return (
                <tr key={l.key} className="align-top">
                  <td className="px-3 py-2">
                    <select
                      aria-label={`Line ${i + 1} item`}
                      aria-describedby={lineErrors[i] || short ? `${tableId}-line-${l.key}-note` : undefined}
                      value={l.itemId}
                      onChange={(e) => update(l.key, { itemId: e.target.value })}
                      className={input}
                    >
                      <option value="">Select item…</option>
                      {items.map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.sku ? `${it.sku} · ` : ""}
                          {it.name}
                        </option>
                      ))}
                    </select>
                    {lineErrors[i] && (
                      <p id={`${tableId}-line-${l.key}-note`} className="mt-1 text-xs text-red-700">
                        {lineErrors[i]}
                      </p>
                    )}
                    {!lineErrors[i] && short && (
                      <p id={`${tableId}-line-${l.key}-note`} className="mt-1 text-xs text-amber-700">
                        More than is in stock here
                      </p>
                    )}
                  </td>
                  <td className="px-3 py-2 pt-3.5 text-right text-sm tabular-nums text-slate-500">
                    {here !== null ? `${fmtQty(here)} ${item!.unit}` : ""}
                  </td>
                  <td className="px-3 py-2">
                    <input
                      aria-label={`Line ${i + 1} quantity`}
                      inputMode="decimal"
                      autoComplete="off"
                      value={l.quantity}
                      placeholder={signed ? "-1 or 5" : "0"}
                      onChange={(e) => update(l.key, { quantity: e.target.value })}
                      aria-invalid={badQty || undefined}
                      className={`${input} text-right tabular-nums`}
                    />
                  </td>
                  {showCost && (
                    <td className="px-3 py-2">
                      {removing ? (
                        <p className="pt-1.5 text-right text-xs text-slate-500">at average</p>
                      ) : (
                        <input
                          aria-label={`Line ${i + 1} unit cost`}
                          inputMode="decimal"
                          autoComplete="off"
                          value={l.unitCost}
                          placeholder={mode === "adjustment" && avg ? avg.toFixed(2) : "0.00"}
                          onChange={(e) => update(l.key, { unitCost: e.target.value })}
                          aria-invalid={badCost || undefined}
                          className={`${input} text-right tabular-nums`}
                        />
                      )}
                    </td>
                  )}
                  {showCost && (
                    <td className="px-3 py-2 pt-3.5 text-right text-sm tabular-nums">
                      {amount ? formatMoney(amount) : ""}
                    </td>
                  )}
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
          <button type="button" onClick={() => setLines((ls) => [...ls, blankStockLine()])} className={btn.ghost}>
            + Add line
          </button>
        </div>
      </div>
    </section>
  );
}

/** Maps server line errors (indexed by submitted line) back to table rows. */
export function rowErrors(lines: StockLine[], serverErrors: Record<number, string> | undefined) {
  const sent = lines.map((l, i) => ({ l, i })).filter(({ l }) => !isBlankStockLine(l));
  const out: Record<number, string> = {};
  for (const [k, msg] of Object.entries(serverErrors ?? {})) {
    const row = sent[Number(k)];
    if (row) out[row.i] = msg;
  }
  return out;
}
