"use client";

import { useActionState, useState } from "react";
import { saveTaxEstimateAction } from "@/app/actions/tax-estimate";
import { FormError, submitWithoutReset } from "@/components/action-form";
import { Amount, BoxTitle, btn, Card, input, Notice, TableScroll, td, tdRight, th, thRight } from "@/components/ui";
import { formatMoney, money } from "@/lib/money";
import {
  EstimateInputError,
  estimateTax,
  RELIEF_POOLS,
  RELIEFS,
  type EstimateInputs,
  type EstimateResult,
  type Relief,
} from "@/lib/tax-estimate/client";

function limitText(r: Relief): string {
  switch (r.kind) {
    case "fixed":
      return `Fixed ${formatMoney(r.amount)}`;
    case "amount":
      return formatMoney(r.limit);
    case "count":
      return `${formatMoney(r.each)} each`;
    case "share":
      return `${formatMoney(r.limit)}, shared`;
  }
}

const field = `${input} w-36 text-right tabular-nums`;

/** The estimate for what is typed, or what is wrong with it. */
function compute(profit: string, inputs: EstimateInputs): { result: EstimateResult | null; problem: string | null } {
  try {
    return { result: estimateTax(profit, inputs), problem: null };
  } catch (err) {
    if (err instanceof EstimateInputError) return { result: null, problem: err.message };
    throw err;
  }
}

function Line({
  name,
  children,
  strong = false,
}: {
  name: React.ReactNode;
  children: React.ReactNode;
  strong?: boolean;
}) {
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm ${strong ? "bg-slate-50 font-semibold text-slate-900" : "text-slate-700"}`}
    >
      <span>{name}</span>
      <span className="text-right text-neutral-900">{children}</span>
    </div>
  );
}

/**
 * The estimate of one year. It is worked out again in the browser as figures
 * are typed (the same pure function the server uses); Save keeps what was
 * typed. Read-only for viewers.
 */
export function TaxEstimateForm({
  year,
  profit,
  initial,
  currency,
  readOnly,
}: {
  year: number;
  profit: string;
  initial: EstimateInputs;
  currency: string;
  readOnly: boolean;
}) {
  const [state, action, pending] = useActionState(saveTaxEstimateAction.bind(null, year), null);
  const [view, setView] = useState(() => ({ inputs: initial, ...compute(profit, initial) }));
  const [dirty, setDirty] = useState(false);
  const { inputs, result, problem } = view;

  const set = (patch: (inputs: EstimateInputs) => Partial<EstimateInputs>) => {
    setView((v) => {
      const next = { ...v.inputs, ...patch(v.inputs) };
      const worked = compute(profit, next);
      // While a field is half typed, the last estimate that could be worked out stays on screen.
      return { inputs: next, result: worked.result ?? v.result, problem: worked.problem };
    });
    setDirty(true);
  };
  const setRelief = (key: string, value: string) => set((v) => ({ reliefs: { ...v.reliefs, [key]: value } }));
  const line = (key: string) => result?.reliefs.find((l) => l.key === key);
  const loss = profit.startsWith("-");
  const noTax = result ? !money(result.chargeableIncome).gt(0) : false;

  return (
    <form
      onSubmit={submitWithoutReset((form) => {
        setDirty(false);
        action(form);
      })}
      className="space-y-6"
    >
      <FormError state={state} />
      {problem && (
        <div role="alert">
          <Notice tone="warning">{problem}</Notice>
        </div>
      )}

      <Card>
        <div className="divide-y divide-neutral-100">
          <Line name={`${loss ? "Loss" : "Profit"} before zakat and tax, ${year}`}>
            <Amount value={profit} />
          </Line>
          <Line
            name={
              <label className="flex flex-wrap items-center gap-2" htmlFor="zakatRate">
                Zakat due, at
                <input
                  id="zakatRate"
                  name="zakatRate"
                  inputMode="decimal"
                  placeholder="0"
                  disabled={readOnly}
                  value={inputs.zakatRate}
                  onChange={(e) => set(() => ({ zakatRate: e.target.value }))}
                  className={`${input} w-20 text-right tabular-nums`}
                />
                % of the profit
              </label>
            }
          >
            <Amount value={result?.zakatDue ?? "0"} />
          </Line>
          <Line name={`${loss ? "Loss" : "Profit"} after zakat`} strong>
            <Amount value={result?.profitAfterZakat ?? profit} />
          </Line>
        </div>
      </Card>

      <section>
        <BoxTitle>A. Tax reliefs of a resident individual</BoxTitle>
        <Card>
          <TableScroll>
            <table className="w-full min-w-[640px]">
              <thead className="border-b border-slate-200">
                <tr>
                  <th className={`${th} w-10`}>#</th>
                  <th className={th}>Relief</th>
                  <th className={thRight}>Limit ({currency})</th>
                  <th className={thRight}>Spent, or number</th>
                  <th className={thRight}>Relief ({currency})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {RELIEFS.map((r, i) => {
                  const l = line(r.key);
                  const firstOfItem = i === 0 || RELIEFS[i - 1].item !== r.item;
                  return (
                    <tr key={r.key}>
                      <td className={`${td} tabular-nums text-slate-400`}>{firstOfItem ? r.item : ""}</td>
                      <td className={td}>
                        <label htmlFor={`relief-${r.key}`}>{r.label}</label>
                        {r.option && (
                          <span className="ml-2 text-xs text-slate-500">option ({r.option === "a" ? "i" : "ii"})</span>
                        )}
                        {l?.note && <span className="ml-2 text-xs text-amber-700">{l.note}</span>}
                      </td>
                      <td className={`${tdRight} whitespace-nowrap text-slate-500`}>{limitText(r)}</td>
                      <td className={tdRight}>
                        {r.kind === "fixed" ? (
                          <span className="text-slate-400">—</span>
                        ) : (
                          <input
                            id={`relief-${r.key}`}
                            name={`relief.${r.key}`}
                            inputMode={r.kind === "amount" ? "decimal" : "numeric"}
                            placeholder={
                              r.kind === "amount" ? "0.00" : r.kind === "count" ? "Children" : "People claiming"
                            }
                            disabled={readOnly}
                            value={inputs.reliefs[r.key] ?? ""}
                            onChange={(e) => setRelief(r.key, e.target.value)}
                            className={`${field} ml-auto`}
                          />
                        )}
                      </td>
                      <td className={tdRight}>
                        <Amount value={l?.allowed ?? "0"} blankZero />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-300 bg-slate-50 font-semibold text-slate-900">
                  <td className={td} colSpan={4}>
                    Total reliefs
                  </td>
                  <td className={tdRight}>
                    <Amount value={result?.totalReliefs ?? "0"} />
                  </td>
                </tr>
              </tfoot>
            </table>
          </TableScroll>
          <p className="border-t border-slate-200 px-4 py-3 text-xs text-slate-500">
            Item 2 is claimed one way or the other: the option worth more counts. {RELIEF_POOLS.medical.label} are
            limited to {formatMoney(RELIEF_POOLS.medical.limit)}. For the mother and father, type how many people claim
            the relief: it is shared equally.
          </p>
        </Card>
      </section>

      <section>
        <BoxTitle>B. Tax</BoxTitle>
        <Card>
          <div className="divide-y divide-slate-100">
            <Line name="Chargeable income, before zakat (profit less reliefs)" strong>
              <Amount value={result?.chargeableIncome ?? "0"} />
            </Line>
            <div className="px-4 py-3 text-sm text-slate-600">
              {noTax ? (
                <p>There is no chargeable income, so no tax to work out.</p>
              ) : (
                <p>
                  Work the tax out from the rate table of the year of assessment and type it below. The rates change
                  every year, so they are not kept here.
                </p>
              )}
              <p className="mt-2 text-xs text-slate-500">
                How: find the band the chargeable income falls in. With 78,000 in a band that starts at 70,000, where
                the first 70,000 is charged 4,400 and the rest 21%: 4,400 + 8,000 × 21% = 4,400 + 1,680 = 6,080.
              </p>
            </div>
            <Line name={<label htmlFor="taxCharged">Tax charged ({currency})</label>}>
              <input
                id="taxCharged"
                name="taxCharged"
                inputMode="decimal"
                placeholder="0.00"
                disabled={readOnly}
                value={inputs.taxCharged}
                onChange={(e) => set(() => ({ taxCharged: e.target.value }))}
                className={field}
              />
            </Line>
          </div>
        </Card>
      </section>

      <section>
        <BoxTitle>C. Zakat rebate</BoxTitle>
        <Card>
          <div className="divide-y divide-slate-100">
            <Line name="Tax charged">
              <Amount value={result?.taxCharged ?? "0"} />
            </Line>
            <Line name={<label htmlFor="zakatPaid">Less: zakat and fitrah already paid ({currency})</label>}>
              <input
                id="zakatPaid"
                name="zakatPaid"
                inputMode="decimal"
                placeholder="0.00"
                disabled={readOnly}
                value={inputs.zakatPaid}
                onChange={(e) => set(() => ({ zakatPaid: e.target.value }))}
                className={field}
              />
            </Line>
            <Line name="Tax to pay" strong>
              <Amount value={result?.taxPayable ?? "0"} />
            </Line>
          </div>
        </Card>
      </section>

      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={pending || problem !== null} className={btn.primary}>
            {pending ? "Saving…" : "Save"}
          </button>
          {state?.ok && !dirty && !pending && <span className="text-sm text-emerald-700">Saved.</span>}
          {dirty && <span className="text-sm text-neutral-500">Not saved yet.</span>}
        </div>
      )}
    </form>
  );
}
