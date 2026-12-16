import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { listDepreciationRuns } from "@/lib/assets";
import { formatDate } from "@/lib/dates";
import { Amount, Badge, btn, Card, EmptyState, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Depreciation" };

export default async function DepreciationRunsPage() {
  const { db, companyId, canWrite } = await ledgerContext();
  const runs = await listDepreciationRuns(db, companyId);
  return (
    <>
      <PageHeader
        back={{ href: "/assets", label: "Fixed assets" }}
        title="Depreciation"
        subtitle="A run brings every asset's depreciation up to a month end and posts it: Dr depreciation expense / Cr accumulated depreciation."
        actions={
          canWrite && (
            <Link href="/assets/depreciation/new" className={btn.primary}>
              New run
            </Link>
          )
        }
      />
      <Card>
        {runs.length === 0 ? (
          <EmptyState title="No depreciation runs yet">Run one at each month end, or once a year: a run catches up every month since the last.</EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Number</th>
                <th className={th}>To</th>
                <th className={th}>Status</th>
                <th className={th}>Notes</th>
                <th className={thRight}>Assets</th>
                <th className={thRight}>Depreciation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {runs.map((r) => (
                <tr key={r.id} className="hover:bg-neutral-50">
                  <td className={`${td} font-medium`}>
                    <Link href={`/assets/depreciation/${r.id}`} className="text-navy-800 hover:underline">
                      {r.label}
                    </Link>
                  </td>
                  <td className={td}>{formatDate(r.runDate)}</td>
                  <td className={td}>{r.status === "posted" ? <Badge tone="green">Posted</Badge> : <Badge>Void</Badge>}</td>
                  <td className={`${td} text-neutral-500`}>{r.notes}</td>
                  <td className={`${tdRight} tabular-nums`}>{r.assets}</td>
                  <td className={tdRight}>
                    <Amount value={r.total} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
