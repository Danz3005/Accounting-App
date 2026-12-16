import { writeContext } from "@/lib/context";
import { monthEnd, previewDepreciation, suggestedRunDate, type DepreciationPreview } from "@/lib/assets";
import { formatDate, isIsoDate, todayIso } from "@/lib/dates";
import { LedgerError } from "@/lib/ledger";
import { FilterForm } from "@/components/filter-form";
import { Amount, BoxTitle, Card, EmptyState, input, label, Notice, PageHeader, TableScroll, td, tdRight, th, thRight } from "@/components/ui";
import { PostDepreciationForm } from "../../asset-forms";

export const metadata = { title: "New depreciation run" };

export default async function NewDepreciationRunPage({ searchParams }: PageProps<"/assets/depreciation/new">) {
  const { db, companyId } = await writeContext();
  const sp = await searchParams;
  // Any day of a month means that month's end.
  const date =
    typeof sp.date === "string" && isIsoDate(sp.date) ? monthEnd(sp.date) : await suggestedRunDate(db, companyId, todayIso());
  let preview: DepreciationPreview | null = null;
  let problem: string | null = null;
  try {
    preview = await previewDepreciation(db, companyId, date);
  } catch (err) {
    if (!(err instanceof LedgerError)) throw err;
    problem = err.message;
  }

  return (
    <>
      <PageHeader
        back={{ href: "/assets/depreciation", label: "Depreciation runs" }}
        title="New depreciation run"
        subtitle={`Depreciation of every asset up to ${formatDate(date)}.`}
      />
      <FilterForm action="/assets/depreciation/new" submitLabel="Preview">
        <div>
          <label className={label} htmlFor="date">Up to the end of</label>
          <input id="date" name="date" type="date" defaultValue={date} className={input} />
        </div>
      </FilterForm>

      {problem && (
        <Notice tone="warning" className="mb-5">
          {problem}
        </Notice>
      )}

      {preview && (
        <>
          <BoxTitle count={preview.lines.length}>Assets in this run</BoxTitle>
          <Card>
            {preview.lines.length === 0 ? (
              <EmptyState title="Nothing to depreciate">
                Every asset is up to date to {formatDate(date)}, or fully depreciated.
              </EmptyState>
            ) : (
              <TableScroll>
                <table className="w-full">
                  <thead className="border-b border-slate-200">
                    <tr>
                      <th className={th}>Asset</th>
                      <th className={th}>Class</th>
                      <th className={thRight}>Cost</th>
                      <th className={thRight}>Depreciated so far</th>
                      <th className={thRight}>This run</th>
                      <th className={thRight}>Net book value after</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {preview.lines.map((l) => (
                      <tr key={l.assetId}>
                        <td className={`${td} font-medium text-slate-900`}>
                          {l.name}
                          {l.reference && <span className="ml-2 text-xs font-normal text-slate-500">{l.reference}</span>}
                        </td>
                        <td className={td}>{l.className}</td>
                        <td className={tdRight}>
                          <Amount value={l.cost} />
                        </td>
                        <td className={tdRight}>
                          <Amount value={l.accumulatedBefore} blankZero />
                        </td>
                        <td className={tdRight}>
                          <Amount value={l.amount} />
                        </td>
                        <td className={tdRight}>
                          <Amount value={l.netBookValueAfter} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-slate-300 bg-slate-50 font-semibold text-slate-900">
                      <td className={td} colSpan={4}>
                        Depreciation to post
                      </td>
                      <td className={tdRight}>
                        <Amount value={preview.total} />
                      </td>
                      <td className={td}></td>
                    </tr>
                  </tfoot>
                </table>
              </TableScroll>
            )}
          </Card>

          {preview.lines.length > 0 && (
            <section className="mt-6">
            <BoxTitle>Post the run</BoxTitle>
            <Card className="p-4">
              <ul className="mb-4 list-disc space-y-1 pl-5 text-sm text-slate-600">
                <li>
                  One journal entry dated {formatDate(date)}: Dr depreciation expense / Cr accumulated depreciation, per class.
                </li>
                <li>
                  {preview.lastRunDate
                    ? `It covers every month after the last run (${formatDate(preview.lastRunDate)}).`
                    : "It is the first run, so it covers every month since each asset started depreciating."}
                </li>
                <li>The date must be in an open period. Only the latest run can be voided.</li>
              </ul>
              <PostDepreciationForm date={date} disabled={false} />
            </Card>
            </section>
          )}
        </>
      )}
    </>
  );
}
