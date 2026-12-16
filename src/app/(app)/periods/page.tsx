import { can } from "@/lib/auth/permissions";
import { ledgerContext } from "@/lib/context";
import { listPeriods } from "@/lib/ledger";
import { formatDate } from "@/lib/dates";
import { setPeriodStatusAction } from "@/app/actions/ledger";
import { ActionButton } from "@/components/action-form";
import { Badge, Card, EmptyState, PageHeader, td, th, TableScroll } from "@/components/ui";
import { AddYearForm } from "./add-year-form";

export const metadata = { title: "Fiscal periods" };

export default async function PeriodsPage() {
  const { db, companyId, role } = await ledgerContext();
  // Closing locks a period for everyone, so it is for owners and accountants.
  const canManage = can(role, "periods.manage");
  const periods = await listPeriods(db, companyId);
  const lastYear = periods.length ? Number(periods[periods.length - 1].endDate.slice(0, 4)) : new Date().getFullYear() - 1;
  const firstYear = periods.length ? Number(periods[0].startDate.slice(0, 4)) : null;

  const years = new Map<string, typeof periods>();
  for (const p of periods) {
    const y = p.startDate.slice(0, 4);
    years.set(y, [...(years.get(y) ?? []), p]);
  }

  return (
    <>
      <PageHeader
        title="Fiscal periods"
        subtitle="Entries can only be posted into an open period. Close a period once its books are final."
        actions={canManage ? <AddYearForm nextYear={lastYear + 1} firstYear={firstYear} /> : undefined}
      />
      {periods.length === 0 ? (
        <Card>
          <EmptyState title="No fiscal periods yet">Add a fiscal year to start posting.</EmptyState>
        </Card>
      ) : (
        <div className="space-y-6">
          {!canManage && (
            <p className="text-sm text-neutral-500">Only owners and accountants can close or reopen periods and add fiscal years.</p>
          )}
          {[...years.entries()].map(([year, ps]) => (
            <Card key={year}>
              <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold">Fiscal year {year}</div>
              <TableScroll>
                <table className="w-full">
                  <thead className="border-b border-slate-200">
                    <tr>
                      <th className={th}>Period</th>
                      <th className={th}>Start</th>
                      <th className={th}>End</th>
                      <th className={th}>Status</th>
                      <th className={th}></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {ps.map((p) => (
                      <tr key={p.id}>
                        <td className={`${td} font-medium text-slate-900`}>{p.name}</td>
                        <td className={td}>{formatDate(p.startDate)}</td>
                        <td className={td}>{formatDate(p.endDate)}</td>
                        <td className={td}>
                          {p.status === "open" ? <Badge tone="info">Open</Badge> : <Badge>Closed</Badge>}
                        </td>
                        <td className={`${td} text-right`}>
                          {!canManage ? null : p.status === "open" ? (
                            <ActionButton
                              action={setPeriodStatusAction.bind(null, p.id, "closed")}
                              confirm={`Close ${p.name}? No entries can be posted into it until it is reopened.`}
                            >
                              Close
                            </ActionButton>
                          ) : (
                            <ActionButton action={setPeriodStatusAction.bind(null, p.id, "open")}>Reopen</ActionButton>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
