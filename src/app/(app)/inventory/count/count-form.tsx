"use client";

import { useActionState, useState } from "react";
import { postStockCountAction } from "@/app/actions/inventory";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { money } from "@/lib/money";
import { FormError, submitWithoutReset } from "@/components/action-form";
import { btn, input, label, td, tdRight, th, thRight, BoxTitle } from "@/components/ui";

export interface CountRow {
  id: number;
  sku: string | null;
  name: string;
  unit: string;
  expected: string;
}

const fmt = (s: string) => {
  const d = money(s);
  return d.toFixed(Math.max(0, d.decimalPlaces()));
};

/** The count sheet: type what is on the shelf; only the differences are posted. */
export function CountForm({ locationId, rows, defaultDate }: { locationId: number; rows: CountRow[]; defaultDate: string }) {
  const [state, action, pending] = useActionState(postStockCountAction, null);
  const [date, setDate] = useState(defaultDate);
  const [reason, setReason] = useState("");
  const [counted, setCounted] = useState<Record<number, string>>({});

  const diffs = rows.map((r) => {
    const text = (counted[r.id] ?? "").trim();
    if (!text) return { state: "blank" as const };
    const c = parseQuantityLike(text);
    if (!c) return { state: "bad" as const };
    return { state: "ok" as const, diff: c.minus(r.expected) };
  });
  const entered = diffs.filter((d) => d.state !== "blank").length;
  const changes = diffs.filter((d) => d.state === "ok" && !d.diff.isZero()).length;
  const bad = diffs.some((d) => d.state === "bad");
  const sentRows = rows.filter((r) => (counted[r.id] ?? "").trim() !== "");

  const payload = JSON.stringify({
    locationId,
    date,
    reason,
    counts: sentRows.map((r) => ({ itemId: r.id, counted: counted[r.id] })),
  });
  // Server errors are indexed by submitted count.
  const serverErrors: Record<number, string> = {};
  for (const [k, msg] of Object.entries(state?.lineErrors ?? {})) {
    const row = sentRows[Number(k)];
    if (row) serverErrors[row.id] = msg;
  }

  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-6">
      <input type="hidden" name="payload" value={payload} />
      <FormError state={state} />
      <section>
        <BoxTitle>Items to count</BoxTitle>
        <div className="overflow-x-auto rounded-[10px] border border-slate-300 bg-white">
          <table className="w-full min-w-[640px]">
            <thead className="border-b border-slate-200">
              <tr>
                <th className={th}>Item</th>
                <th className={thRight}>Expected</th>
                <th className={`${thRight} w-40`}>Counted</th>
                <th className={thRight}>Difference</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r, i) => {
                const d = diffs[i];
                return (
                  <tr key={r.id} className="align-top">
                    <td className={td}>
                      {r.name}
                      {r.sku && <span className="ml-2 text-xs text-slate-500">{r.sku}</span>}
                      {serverErrors[r.id] && <p id={`count-err-${r.id}`} className="mt-1 text-xs text-red-700">{serverErrors[r.id]}</p>}
                    </td>
                    <td className={`${tdRight} tabular-nums text-slate-500`}>
                      {fmt(r.expected)} <span className="text-xs">{r.unit}</span>
                    </td>
                    <td className="px-4 py-1.5">
                      <input
                        aria-label={`Counted ${r.name}`}
                        inputMode="decimal"
                        autoComplete="off"
                        value={counted[r.id] ?? ""}
                        onChange={(e) => setCounted((c) => ({ ...c, [r.id]: e.target.value }))}
                        placeholder="not counted"
                        aria-invalid={d.state === "bad" || !!serverErrors[r.id] || undefined}
                        aria-describedby={serverErrors[r.id] ? `count-err-${r.id}` : undefined}
                        className={`${input} text-right tabular-nums`}
                      />
                    </td>
                    <td className={`${tdRight} tabular-nums`}>
                      {d.state === "ok" &&
                        (d.diff.isZero() ? (
                          <span className="text-slate-400">matches</span>
                        ) : (
                          <span className={d.diff.lt(0) ? "text-red-700" : "text-emerald-700"}>
                            {d.diff.gt(0) ? "+" : ""}
                            {fmt(d.diff.toFixed())}
                          </span>
                        ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[12rem_minmax(0,1fr)]">
        <div>
          <label className={label} htmlFor="count-date">Count date</label>
          <input id="count-date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} className={input} />
        </div>
        <div>
          <label className={label} htmlFor="count-reason">Note</label>
          <input
            id="count-reason"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Month-end count (optional)"
            className={input}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="text-sm text-neutral-500">
          {entered} counted, {changes} {changes === 1 ? "difference" : "differences"}. Items left blank are not changed.
          Differences are posted at average cost against the inventory adjustments account.
        </p>
        <button
          type="submit"
          disabled={changes === 0 || bad || !date || pending}
          className={btn.primary}
          onClick={(e) => {
            if (!window.confirm(`Post ${changes} count ${changes === 1 ? "difference" : "differences"}?`)) e.preventDefault();
          }}
        >
          {pending ? "Posting…" : "Post count"}
        </button>
      </div>
    </form>
  );
}
