import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { listRecurring } from "@/lib/invoicing";
import { formatDate, todayIso } from "@/lib/dates";
import { Amount, Badge, btn, Card, EmptyState, ExportLink, PageHeader, RecurringStatusBadge, td, tdRight, th, thRight } from "@/components/ui";
import { RunDueButton } from "./run-due-button";

export const metadata = { title: "Recurring invoices" };

export default async function RecurringInvoicesPage() {
  const { db, companyId, canWrite } = await ledgerContext();
  const today = todayIso();
  const schedules = await listRecurring(db, companyId);
  const due = schedules.filter((s) => s.status === "active" && s.nextDate !== null && s.nextDate <= today);

  return (
    <>
      <PageHeader
        title="Recurring invoices"
        subtitle="Schedules that create draft invoices for you to review and issue."
        actions={
          <>
            <ExportLink href="/export/recurring-invoices" />
            {canWrite && (
              <>
                <Link href="/invoices/recurring/new" className={due.length ? btn.secondary : btn.primary}>
                  New schedule
                </Link>
                <RunDueButton due={due.length > 0}>Create due invoices ({due.length})</RunDueButton>
              </>
            )}
          </>
        }
      />
      {due.length > 0 && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {due.length} schedule{due.length === 1 ? " has" : "s have"} invoices due. Creating them makes drafts; nothing
          is posted until you issue each one.
        </div>
      )}
      <Card className="overflow-x-auto">
        {schedules.length === 0 ? (
          <EmptyState title="No recurring invoices yet">
            {canWrite ? (
              <>
                <Link href="/invoices/recurring/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
                  Create a schedule
                </Link>{" "}
                for retainers, rent, subscriptions and other invoices that repeat.
              </>
            ) : (
              "Schedules are for retainers, rent, subscriptions and other invoices that repeat."
            )}
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Schedule</th>
                <th className={th}>Customer</th>
                <th className={th}>Repeats</th>
                <th className={th}>Next invoice</th>
                <th className={th}>Status</th>
                <th className={thRight}>Created</th>
                <th className={thRight}>Each invoice</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {schedules.map((s) => {
                const isDue = s.status === "active" && s.nextDate !== null && s.nextDate <= today;
                return (
                  <tr key={s.id} className="hover:bg-neutral-50">
                    <td className={td}>
                      <Link href={`/invoices/recurring/${s.id}`} className="font-medium text-navy-800 hover:underline">
                        {s.name}
                      </Link>
                    </td>
                    <td className={td}>{s.customerName}</td>
                    <td className={td}>{s.describe}</td>
                    <td className={`${td} whitespace-nowrap`}>
                      {s.status === "active" && s.nextDate ? formatDate(s.nextDate) : "—"}
                      {isDue && (
                        <span className="ml-2">
                          <Badge tone="amber">Due</Badge>
                        </span>
                      )}
                    </td>
                    <td className={td}>
                      <RecurringStatusBadge status={s.status} />
                    </td>
                    <td className={`${tdRight} tabular-nums`}>{s.invoicesCreated}</td>
                    <td className={tdRight}>
                      <Amount currency={s.currency} value={s.total} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
