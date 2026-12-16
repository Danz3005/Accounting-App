import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { importedMessage } from "@/lib/imports/fields";
import { formatDate, todayIso } from "@/lib/dates";
import { agedPayables, billStats, countBills, listBills, owedOnBills, parseDueWindow, type BillFilter } from "@/lib/purchasing";
import { trend, trendDate } from "@/lib/trend";
import { Stat, StatStrip, TrendNote, TrendPill } from "@/components/stats";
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
  pageOf,
  readListParams,
} from "@/components/list-page";
import { Amount, BillStatusBadge, btn, EmptyState, ExportLink, Notice, PageHeader, SettingsGear, td, tdRight, th, thRight, rowClickable, rowLink } from "@/components/ui";

export const metadata = { title: "Bills" };

const FILTERS: Array<{ key: BillFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "draft", label: "Drafts" },
  { key: "unpaid", label: "Unpaid" },
  { key: "overdue", label: "Overdue" },
  { key: "paid", label: "Paid" },
  { key: "void", label: "Void" },
];

export default async function BillsPage({ searchParams }: PageProps<"/bills">) {
  const { db, companyId, company, multiCurrency, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const imported = importedMessage("bills", sp);
  const today = todayIso();
  const { q, range, requested, from, to } = readListParams(sp, today);
  // `due` (from the dashboard's "Bills due soon") narrows unpaid bills to a due-date window.
  const due = parseDueWindow(sp.due, today);
  const filter = due ? "unpaid" : (FILTERS.find((f) => f.key === sp.status)?.key ?? "all");
  const opts = { filter, search: q, today, from, to, dueFrom: due?.from, dueTo: due?.to };
  const [total, stats, earlier] = await Promise.all([
    countBills(db, companyId, opts),
    billStats(db, companyId, today),
    agedPayables(db, companyId, { asOf: trendDate(today) }).then(owedOnBills),
  ]);
  const { page, pages, offset, limit } = pageOf(total, requested);
  const rows = total === 0 ? [] : await listBills(db, companyId, { ...opts, limit, offset });
  const outstandingTrend = trend(stats.outstanding, earlier.outstanding);
  const overdueTrend = trend(stats.overdue, earlier.overdue);
  const filtered = Boolean(q) || filter !== "all" || range !== "all";
  // Picking a status chip leaves the due window; paging and exporting keep it.
  const url = (o: { status?: string; page?: number }) =>
    listUrl("/bills", { status: o.status ?? filter, due: o.status ? undefined : due?.key, range, q, page: o.page });

  return (
    <>
      <PageHeader
        title="Bills"
        titleAside={<SettingsGear href="/bills/settings" label="Bill settings" />}
        subtitle="What you owe suppliers: their invoices, and stock received on account."
        actions={
          <>
            <ExportLink href={url({}).replace("/bills", "/export/bills")} />
            {canWrite && (
              <>
                <Link href="/bills/import" className={btn.secondary}>
                  Import CSV
                </Link>
                <Link href="/bills/new" className={btn.primary}>
                  New bill
                </Link>
              </>
            )}
          </>
        }
      />
      {imported && <Notice className="mb-5">{imported}</Notice>}

      <StatStrip className="mb-5">
        <Stat
          title={`You owe${multiCurrency ? ` (${company.baseCurrency})` : ""}`}
          subtitle={`${stats.outstandingCount} unpaid bill${stats.outstandingCount === 1 ? "" : "s"}`}
          value={<Amount value={stats.outstanding} />}
          pill={<TrendPill trend={outstandingTrend} />}
          note={<TrendNote trend={outstandingTrend} />}
        />
        <Stat
          title={`Overdue${multiCurrency ? ` (${company.baseCurrency})` : ""}`}
          subtitle={`${stats.overdueCount} past due date`}
          value={<Amount value={stats.overdue} />}
          pill={<TrendPill trend={overdueTrend} />}
          note={<TrendNote trend={overdueTrend} />}
        />
        <Stat
          title="Drafts"
          subtitle="Not yet posted"
          value={stats.drafts}
          note={stats.drafts > 0 ? "Posting them records them in the ledger" : "Nothing waiting"}
        />
      </StatStrip>

      <ListCard
        toolbar={
          <ListToolbar
            action="/bills"
            chips={FILTERS.map((f) => ({ label: f.label, href: url({ status: f.key }), active: filter === f.key }))}
            chipsLabel="Bill status"
            keep={{ status: filter, due: due?.key }}
            range={range}
            search={{ placeholder: "Search number, supplier, their invoice no.", label: "Search bills", value: q }}
          />
        }
      >
        {due && (
          <Notice tone="info" className="mb-3">
            Showing unpaid bills due from {formatDate(due.from)} to {formatDate(due.to)}.{" "}
            <Link href={url({ status: "unpaid" })} className="font-medium underline">
              Show all unpaid bills
            </Link>
          </Notice>
        )}
        {rows.length === 0 ? (
          <EmptyState title={filtered ? "No bills match" : "No bills yet"}>
            {!filtered && canWrite && (
              <Link href="/bills/new" className="font-medium text-slate-900 underline">
                Enter your first bill
              </Link>
            )}
          </EmptyState>
        ) : (
          <>
            <ListTable>
              <thead className={listHead}>
                <tr>
                  <th className={th}>Date</th>
                  <th className={th}>Reference</th>
                  <th className={`${th} w-full`}>Contact</th>
                  <th className={th}>Due</th>
                  <th className={th}>Status</th>
                  <th className={thRight}>Total</th>
                  <th className={thRight}>Balance</th>
                  <th className={menuHead}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((b) => (
                  <tr key={b.id} className={rowClickable}>
                    <td className={`${td} whitespace-nowrap`}>{formatDate(b.billDate)}</td>
                    <td className={td}>
                      <Link href={`/bills/${b.id}`} className={`whitespace-nowrap font-medium text-slate-900 hover:underline ${rowLink}`}>
                        {b.label}
                      </Link>
                      {(b.supplierReference || b.receiptId) && (
                        <div className="text-xs text-slate-500">
                          {b.supplierReference}
                          {b.receiptId && <>{b.supplierReference ? " · " : ""}stock receipt</>}
                        </div>
                      )}
                    </td>
                    <td className={td}>
                      <ContactCell name={b.supplierName} />
                    </td>
                    <td className={`${td} whitespace-nowrap ${b.overdue ? "font-medium text-red-700" : ""}`}>{formatDate(b.dueDate)}</td>
                    <td className={td}>
                      <BillStatusBadge status={b.status} overdue={b.overdue} total={b.total} balance={b.balance} />
                    </td>
                    <td className={tdRight}>
                      <Amount currency={listCurrency(b.currency, company.baseCurrency)} value={b.total} className={b.status === "void" ? "text-slate-400 line-through" : ""} />
                    </td>
                    <td className={tdRight}>
                      <Amount currency={listCurrency(b.currency, company.baseCurrency)} value={b.balance} blankZero />
                    </td>
                    <td className={menuCell}>
                      <RowMenu
                        label={b.status === "draft" ? "draft bill" : b.label}
                        items={[
                          { href: `/bills/${b.id}`, label: "View" },
                          ...(b.status === "draft" && canWrite ? [{ href: `/bills/${b.id}/edit`, label: "Edit draft" }] : []),
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
            <ListFooter total={total} page={page} pages={pages} shown={rows.length} href={(p) => url({ page: p })} />
          </>
        )}
      </ListCard>
    </>
  );
}
