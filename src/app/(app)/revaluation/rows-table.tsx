import { formatRate } from "@/lib/currency/convert";
import { money } from "@/lib/money";
import { Amount, td, tdRight, th, thRight } from "@/components/ui";

export interface RevaluationTableRow {
  kind: "receivable" | "payable" | "bank";
  label: string;
  currency: string;
  foreignBalance: string;
  rate: string | null;
  baseBefore: string;
  baseAfter: string | null;
  adjustment: string | null;
}

/** Gain (positive) or loss of one row: more owed to a supplier is a loss. */
const gainOf = (r: RevaluationTableRow) =>
  r.adjustment === null ? null : r.kind === "payable" ? money(r.adjustment).neg().toFixed(4) : r.adjustment;

/** The balances a revaluation looks at, per currency, with the gain or loss on each. */
export function RevaluationRows({
  rows,
  baseCurrency,
  netGain,
}: {
  rows: RevaluationTableRow[];
  baseCurrency: string;
  netGain: string;
}) {
  return (
    <table className="w-full">
      <thead className="border-b border-neutral-200">
        <tr>
          <th className={th}>Balance</th>
          <th className={thRight}>In its currency</th>
          <th className={thRight}>Rate</th>
          <th className={thRight}>In the books ({baseCurrency})</th>
          <th className={thRight}>At this rate ({baseCurrency})</th>
          <th className={thRight}>Gain / (loss)</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-neutral-100">
        {rows.map((r, i) => {
          const gain = gainOf(r);
          return (
            <tr key={i}>
              <td className={`${td} font-medium text-neutral-900`}>
                {r.label}
                {r.kind !== "bank" && <span className="ml-2 text-xs font-normal text-neutral-500">undone the next day</span>}
              </td>
              <td className={`${tdRight} tabular-nums`}>
                {r.currency} <Amount value={r.foreignBalance} />
              </td>
              <td className={`${tdRight} tabular-nums`}>
                {r.rate ? formatRate(r.rate) : <span className="text-amber-700">No rate</span>}
              </td>
              <td className={tdRight}>
                <Amount value={r.baseBefore} />
              </td>
              <td className={tdRight}>{r.baseAfter === null ? "–" : <Amount value={r.baseAfter} />}</td>
              <td className={tdRight}>{gain === null ? "–" : <Amount value={gain} />}</td>
            </tr>
          );
        })}
      </tbody>
      <tfoot className="border-t border-neutral-200 bg-neutral-50">
        <tr>
          <td className={`${td} font-semibold text-neutral-900`} colSpan={5}>
            Net unrealised gain / (loss)
          </td>
          <td className={`${tdRight} font-semibold`}>
            <Amount value={netGain} />
          </td>
        </tr>
      </tfoot>
    </table>
  );
}
