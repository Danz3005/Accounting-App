import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { listRecurring, recurringDraftCount, recurringStats } from "@/lib/invoicing";
import { counted, Stat, StatStrip } from "@/components/stats";
import { TREND_DAYS } from "@/lib/trend";
import { formatDate, todayIso } from "@/lib/dates";
import { RowMenu } from "@/components/list-controls";
import {
  ContactCell,
  ListCard,
  listCurrency,
  ListFooter,
  listHead,
  ListTable,
  ListToolbar,
  listUrl,
  menuCell,
  menuHead,
  slicePage,
} from "@/components/list-page";
import {
  Amount,
  Badge,
  btn,
  EmptyState,
  ExportLink,
  PageHeader,
  RecurringStatusBadge,
  td,
  tdRight,
  th,
  thRight,
  rowClickable,
  rowLink,
} from "@/components/ui";
import { RunDueButton } from "./run-due-button";

export const metadata = { title: "Recurring invoices" };

export default async function RecurringInvoicesPage({
  searchParams,
}: PageProps<"/invoices/recurring">) {
  const { db, companyId, company, multiCurrency, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const today = todayIso();
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const [all, drafts] = await Promise.all([
    listRecurring(db, companyId),
    recurringDraftCount(db, companyId),
  ]);
  const stats = recurringStats(all, today);
  const due = all.filter(
    (s) => s.status === "active" && s.nextDate !== null && s.nextDate <= today,
  );
  const needle = q.toLowerCase();
  const matching = needle
    ? all.filter(
        (s) =>
          s.name.toLowerCase().includes(needle) ||
          s.customerName.toLowerCase().includes(needle),
      )
    : all;
  const {
    rows: schedules,
    total,
    page,
    pages,
  } = slicePage(matching, Math.max(1, Math.floor(Number(sp.page)) || 1));
  const url = (p?: number) => listUrl("/invoices/recurring", { q, page: p });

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
          {due.length} schedule{due.length === 1 ? " has" : "s have"} invoices
          due. Creating them makes drafts; nothing is posted until you issue
          each one.
        </div>
      )}
      <StatStrip className="mb-5">
        <Stat
          title="Active schedules"
          subtitle={`${stats.paused} paused · ${stats.finished} finished`}
          value={stats.active}
          note={stats.active > 0 ? "Creating drafts on their dates" : "None running"}
        />
        <Stat
          title="Due now"
          subtitle="Schedules with invoices to create"
          value={stats.due}
          note={
            stats.due === 0
              ? "Nothing due"
              : canWrite
                ? "Use Create due invoices"
                : "Waiting to be created"
          }
        />
        <Stat
          title={`Next ${TREND_DAYS} days${multiCurrency ? ` (${company.baseCurrency})` : ""}`}
          subtitle={`${counted(stats.upcomingCount, "invoice")} to create`}
          value={<Amount value={stats.upcomingTotal} />}
          note={
            <>
              Up to {formatDate(stats.until)}
              {stats.upcomingForeign > 0 &&
                ` · ${counted(stats.upcomingForeign, "invoice")} in other currencies not included`}
            </>
          }
        />
        <Stat
          title="Drafts to review"
          subtitle="Made by schedules"
          value={drafts}
          note={drafts > 0 ? "Issue them to post them to the ledger" : "Nothing waiting"}
          href="/invoices?status=draft"
        />
      </StatStrip>
      <ListCard
        toolbar={
          <ListToolbar
            action="/invoices/recurring"
            search={{
              placeholder: "Search schedule or customer",
              label: "Search schedules",
              value: q,
            }}
          />
        }
      >
        {schedules.length === 0 && q ? (
          <EmptyState title="No schedules match" />
        ) : schedules.length === 0 ? (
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
          <>
            <ListTable>
              <thead className={listHead}>
                <tr>
                  <th className={th}>Schedule</th>
                  <th className={`${th} w-full`}>Contact</th>
                  <th className={th}>Repeats</th>
                  <th className={th}>Next invoice</th>
                  <th className={th}>Status</th>
                  <th className={thRight}>Created</th>
                  <th className={thRight}>Each invoice</th>
                  <th className={menuHead}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {schedules.map((s) => {
                  const isDue =
                    s.status === "active" &&
                    s.nextDate !== null &&
                    s.nextDate <= today;
                  return (
                    <tr key={s.id} className={rowClickable}>
                      <td className={td}>
                        <Link
                          href={`/invoices/recurring/${s.id}`}
                          className={`font-medium text-slate-900 hover:underline ${rowLink}`}
                        >
                          {s.name}
                        </Link>
                      </td>
                      <td className={td}>
                        <ContactCell name={s.customerName} />
                      </td>
                      <td className={td}>{s.describe}</td>
                      <td className={`${td} whitespace-nowrap`}>
                        {s.status === "active" && s.nextDate
                          ? formatDate(s.nextDate)
                          : "—"}
                        {isDue && (
                          <span className="ml-2">
                            <Badge tone="pending">Due</Badge>
                          </span>
                        )}
                      </td>
                      <td className={td}>
                        <RecurringStatusBadge status={s.status} />
                      </td>
                      <td className={`${tdRight} tabular-nums`}>
                        {s.invoicesCreated}
                      </td>
                      <td className={tdRight}>
                        <Amount currency={listCurrency(s.currency, company.baseCurrency)} value={s.total} />
                      </td>
                      <td className={menuCell}>
                        <RowMenu
                          label={s.name}
                          items={[
                            {
                              href: `/invoices/recurring/${s.id}`,
                              label: "View",
                            },
                            ...(canWrite ? [{ href: `/invoices/recurring/${s.id}/edit`, label: "Edit" }] : []),
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </ListTable>
            <ListFooter
              total={total}
              page={page}
              pages={pages}
              shown={schedules.length}
              href={url}
            />
          </>
        )}
      </ListCard>
    </>
  );
}
