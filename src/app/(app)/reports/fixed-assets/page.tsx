import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { assetSchedule } from "@/lib/assets";
import { todayIso } from "@/lib/dates";
import { formatTaxRate } from "@/lib/tax/format";
import { Amount, btn, Card, EmptyState, ExportLink, input, label, PageHeader, td, tdRight, th, thRight } from "@/components/ui";
import { LedgerCheck } from "../../assets/ledger-check";

export const metadata = { title: "Fixed asset schedule" };

export default async function FixedAssetSchedulePage({ searchParams }: PageProps<"/reports/fixed-assets">) {
  const { db, company, companyId } = await ledgerContext();
  const sp = await searchParams;
  const typed = typeof sp.year === "string" ? Number(sp.year) : NaN;
  const year = Number.isInteger(typed) && typed >= 1900 && typed <= 9999 ? typed : Number(todayIso().slice(0, 4));
  const schedule = await assetSchedule(db, companyId, { year });

  return (
    <>
      <PageHeader
        title="Fixed asset schedule"
        subtitle={`${company.name} · year ended 31 December ${year} · ${company.baseCurrency}`}
        actions={schedule.rows.length > 0 ? <ExportLink href={`/export/fixed-assets?year=${year}`} /> : undefined}
      />
      <form className="mb-4 flex flex-wrap items-end gap-3" method="get">
        <div>
          <label className={label} htmlFor="year">Year</label>
          <input id="year" name="year" type="number" min={1900} max={9999} defaultValue={year} className={`${input} w-28`} />
        </div>
        <button type="submit" className={btn.secondary}>
          Update
        </button>
      </form>
      {schedule.rows.length > 0 && <LedgerCheck check={schedule.check} reconciles={schedule.reconciles} asOf={schedule.to} />}
      <Card>
        {schedule.rows.length === 0 ? (
          <EmptyState title="No fixed assets in this year">
            Assets are kept in the{" "}
            <Link href="/assets" className="underline">
              fixed asset register
            </Link>
            .
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Class</th>
                <th className={thRight}>Rate</th>
                <th className={thRight}>Opening net book value</th>
                <th className={thRight}>Additions</th>
                <th className={thRight}>Depreciation</th>
                <th className={thRight}>Disposals</th>
                <th className={thRight}>Closing net book value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {schedule.rows.map((r) => (
                <tr key={r.classId}>
                  <td className={`${td} font-medium text-neutral-900`}>{r.className}</td>
                  <td className={`${tdRight} tabular-nums text-neutral-500`}>{formatTaxRate(r.rate)}</td>
                  <td className={tdRight}>
                    <Amount value={r.opening} blankZero />
                  </td>
                  <td className={tdRight}>
                    <Amount value={r.additions} blankZero />
                  </td>
                  <td className={tdRight}>
                    <Amount value={r.depreciation} blankZero />
                  </td>
                  <td className={tdRight}>
                    <Amount value={r.disposals} blankZero />
                  </td>
                  <td className={tdRight}>
                    <Amount value={r.closing} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-neutral-300 bg-neutral-50 font-semibold text-neutral-900">
                <td className={td} colSpan={2}>
                  Total
                </td>
                <td className={tdRight}>
                  <Amount value={schedule.totals.opening} />
                </td>
                <td className={tdRight}>
                  <Amount value={schedule.totals.additions} />
                </td>
                <td className={tdRight}>
                  <Amount value={schedule.totals.depreciation} />
                </td>
                <td className={tdRight}>
                  <Amount value={schedule.totals.disposals} />
                </td>
                <td className={tdRight}>
                  <Amount value={schedule.totals.closing} />
                </td>
              </tr>
            </tfoot>
          </table>
        )}
      </Card>
      {schedule.rows.length > 0 && (
        <p className="mt-4 max-w-3xl text-sm text-neutral-500">
          Closing value = opening + additions − depreciation − disposals. Additions are assets bought in the year, at cost
          less any depreciation brought over with them. Disposals are the net book value of assets that left the register.
        </p>
      )}
    </>
  );
}
