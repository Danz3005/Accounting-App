import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { assetSchedule } from "@/lib/assets";
import { todayIso } from "@/lib/dates";
import { formatTaxRate } from "@/lib/tax/format";
import { FilterForm } from "@/components/filter-form";
import {
  Amount,
  BoxTitle,
  Card,
  EmptyState,
  ExportLink,
  input,
  label,
  PageHeader,
  TableScroll,
  td,
  tdRight,
  th,
  thRight,
} from "@/components/ui";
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
      <FilterForm stretch action="/reports/fixed-assets">
        <div>
          <label className={label} htmlFor="year">Year</label>
          <input
            id="year"
            name="year"
            type="number"
            min={1900}
            max={9999}
            defaultValue={year}
            className={`${input} w-28`}
          />
        </div>
      </FilterForm>
      {schedule.rows.length > 0 && (
        <LedgerCheck check={schedule.check} reconciles={schedule.reconciles} asOf={schedule.to} />
      )}
      <BoxTitle>By asset class</BoxTitle>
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
          <TableScroll>
            <table className="w-full min-w-[720px]">
              <thead className="border-b border-slate-200">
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
              <tbody className="divide-y divide-slate-100">
                {schedule.rows.map((r) => (
                  <tr key={r.classId}>
                    <td className={`${td} font-medium text-slate-900`}>{r.className}</td>
                    <td className={`${tdRight} tabular-nums text-slate-600`}>{formatTaxRate(r.rate)}</td>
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
                <tr className="border-t-2 border-slate-300 bg-slate-50 font-semibold text-slate-900">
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
          </TableScroll>
        )}
      </Card>
      {schedule.rows.length > 0 && (
        <p className="mt-3 max-w-3xl text-sm text-slate-500">
          Closing value = opening + additions − depreciation − disposals. Additions are assets bought in the year, at
          cost less any depreciation brought over with them. Disposals are the net book value of assets that left the
          register.
        </p>
      )}
    </>
  );
}
