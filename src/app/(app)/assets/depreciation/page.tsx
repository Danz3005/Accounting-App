import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { listDepreciationRuns } from "@/lib/assets";
import { formatDate } from "@/lib/dates";
import { Amount, Badge, BoxTitle, btn, Card, EmptyState, PageHeader, rowClickable, rowLink, TableScroll, td, tdRight, th, thRight } from "@/components/ui";
import { AssetTabs } from "../subnav";

export const metadata = { title: "Depreciation runs" };

export default async function DepreciationRunsPage() {
  const { db, companyId, canWrite } = await ledgerContext();
  const runs = await listDepreciationRuns(db, companyId);
  return (
    <>
      <PageHeader
        title="Depreciation runs"
        subtitle="A run brings every asset's depreciation up to a month end and posts it: Dr depreciation expense / Cr accumulated depreciation."
        actions={
          canWrite && (
            <Link href="/assets/depreciation/new" className={btn.primary}>
              New run
            </Link>
          )
        }
      />
      <AssetTabs current="/assets/depreciation" />
      <BoxTitle count={runs.length}>All runs</BoxTitle>
      <Card>
        {runs.length === 0 ? (
          <EmptyState title="No depreciation runs yet">Run one at each month end, or once a year: a run catches up every month since the last.</EmptyState>
        ) : (
          <TableScroll>
            <table className="w-full">
              <thead className="border-b border-slate-200">
                <tr>
                  <th className={th}>Number</th>
                  <th className={th}>To</th>
                  <th className={th}>Status</th>
                  <th className={th}>Notes</th>
                  <th className={thRight}>Assets</th>
                  <th className={thRight}>Depreciation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {runs.map((r) => (
                  <tr key={r.id} className={rowClickable}>
                    <td className={`${td} font-medium`}>
                      <Link href={`/assets/depreciation/${r.id}`} className={`text-slate-900 hover:underline ${rowLink}`}>
                        {r.label}
                      </Link>
                    </td>
                    <td className={td}>{formatDate(r.runDate)}</td>
                    <td className={td}>{r.status === "posted" ? <Badge tone="ok">Posted</Badge> : <Badge tone="neutral">Void</Badge>}</td>
                    <td className={`${td} w-full text-slate-500`}>{r.notes}</td>
                    <td className={`${tdRight} tabular-nums`}>{r.assets}</td>
                    <td className={tdRight}>
                      <Amount value={r.total} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </Card>
    </>
  );
}
