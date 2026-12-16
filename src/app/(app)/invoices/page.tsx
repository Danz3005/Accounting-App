import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { importedMessage } from "@/lib/imports/fields";
import { mailAvailable } from "@/lib/mail";
import { agedReceivables, countInvoices, invoiceStats, listInvoices, owedOnInvoices, type InvoiceFilter } from "@/lib/invoicing";
import { trend, trendDate } from "@/lib/trend";
import { Stat, StatStrip, TrendNote, TrendPill } from "@/components/stats";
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
  pageOf,
  readListParams,
} from "@/components/list-page";
import { Amount, btn, EmptyState, ExportLink, InvoiceStatusBadge, Notice, PageHeader, SettingsGear, td, tdRight, th, thRight, rowClickable, rowLink } from "@/components/ui";

export const metadata = { title: "Invoices" };

/** "Sent" is issued and still owed (overdue included); void invoices show under All only. */
const FILTERS: Array<{ key: InvoiceFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "draft", label: "Draft" },
  { key: "unpaid", label: "Sent" },
  { key: "overdue", label: "Overdue" },
  { key: "paid", label: "Paid" },
];

/** With email set up: issued, still owed and never emailed (the dashboard's to-do links here). */
const UNSENT: { key: InvoiceFilter; label: string } = { key: "unsent", label: "Not emailed" };

export default async function InvoicesPage({ searchParams }: PageProps<"/invoices">) {
  const { db, companyId, company, multiCurrency, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const imported = importedMessage("invoices", sp);
  const today = todayIso();
  const { q, range, requested, from, to } = readListParams(sp, today);
  const filters = mailAvailable() ? [...FILTERS.slice(0, 3), UNSENT, ...FILTERS.slice(3)] : FILTERS;
  const filter = filters.find((f) => f.key === sp.status)?.key ?? "all";
  const opts = { filter, search: q, today, from, to };

  const [total, stats, earlier] = await Promise.all([
    countInvoices(db, companyId, opts),
    invoiceStats(db, companyId, today),
    agedReceivables(db, companyId, { asOf: trendDate(today) }).then(owedOnInvoices),
  ]);
  const { page, pages, offset, limit } = pageOf(total, requested);
  const rows = total === 0 ? [] : await listInvoices(db, companyId, { ...opts, limit, offset });
  const outstandingTrend = trend(stats.outstanding, earlier.outstanding);
  const overdueTrend = trend(stats.overdue, earlier.overdue);
  const filtered = Boolean(q) || filter !== "all" || range !== "all";
  const url = (o: { status?: string; page?: number }) =>
    listUrl("/invoices", { status: o.status ?? filter, range, q, page: o.page });

  return (
    <>
      <PageHeader
        title="Invoices"
        titleAside={<SettingsGear href="/invoices/settings" label="Invoice settings" />}
        subtitle="Draft, issue and keep every invoice you send."
        actions={
          <>
            <ExportLink href={url({}).replace("/invoices", "/export/invoices")} />
            {canWrite && (
              <>
                <Link href="/invoices/import" className={btn.secondary}>
                  Import CSV
                </Link>
                <Link href="/invoices/new" className={btn.primary}>
                  New invoice
                </Link>
              </>
            )}
          </>
        }
      />
      {imported && <Notice className="mb-5">{imported}</Notice>}

      <StatStrip className="mb-5">
        <Stat
          title={`Outstanding${multiCurrency ? ` (${company.baseCurrency})` : ""}`}
          subtitle={`${stats.outstandingCount} unpaid invoice${stats.outstandingCount === 1 ? "" : "s"}`}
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
          subtitle="Not yet issued"
          value={stats.drafts}
          note={stats.drafts > 0 ? "Issue them to post them to the ledger" : "Nothing waiting"}
        />
      </StatStrip>

      <ListCard
        toolbar={
          <ListToolbar
            action="/invoices"
            chips={filters.map((f) => ({ label: f.label, href: url({ status: f.key }), active: filter === f.key }))}
            chipsLabel="Invoice status"
            keep={{ status: filter }}
            range={range}
            search={{ placeholder: "Search invoice # or customer", label: "Search invoices", value: q }}
          />
        }
      >
        {rows.length === 0 ? (
          <EmptyState title={filtered ? "No invoices match" : "No invoices yet"}>
            {!filtered && canWrite && (
              <Link href="/invoices/new" className="font-medium text-slate-900 underline">
                Create your first invoice
              </Link>
            )}
          </EmptyState>
        ) : (
          <>
            <ListTable>
              <thead className={listHead}>
                <tr>
                  <th className={th}>Issue date</th>
                  <th className={th}>Reference</th>
                  <th className={`${th} w-full`}>Contact</th>
                  <th className={th}>Due date</th>
                  <th className={th}>Status</th>
                  <th className={thRight}>Amount</th>
                  <th className={thRight}>Balance</th>
                  <th className={menuHead}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((i) => (
                  <tr key={i.id} className={rowClickable}>
                    <td className={`${td} whitespace-nowrap`}>{formatDate(i.issueDate)}</td>
                    <td className={td}>
                      <Link href={`/invoices/${i.id}`} className={`whitespace-nowrap font-medium text-slate-900 hover:underline ${rowLink}`}>
                        {i.label}
                      </Link>
                      {i.reference && <div className="max-w-56 truncate text-xs text-slate-500" title={i.reference}>{i.reference}</div>}
                    </td>
                    <td className={td}>
                      <ContactCell name={i.customerName} />
                    </td>
                    <td className={`${td} whitespace-nowrap ${i.overdue ? "font-medium text-red-700" : ""}`}>
                      {formatDate(i.dueDate)}
                    </td>
                    <td className={td}>
                      <InvoiceStatusBadge status={i.status} overdue={i.overdue} total={i.total} balance={i.balance} />
                    </td>
                    <td className={tdRight}>
                      <Amount value={i.total} currency={listCurrency(i.currency, company.baseCurrency)} className={i.status === "void" ? "text-slate-400 line-through" : ""} />
                    </td>
                    <td className={tdRight}>{i.status === "issued" && <Amount value={i.balance} currency={listCurrency(i.currency, company.baseCurrency)} blankZero />}</td>
                    <td className={menuCell}>
                      <RowMenu
                        label={i.status === "draft" ? "draft invoice" : i.label}
                        items={[
                          { href: `/invoices/${i.id}`, label: "View" },
                          ...(i.status !== "draft"
                            ? [{ href: `/invoices/${i.id}/pdf`, label: "Download PDF", newTab: true }]
                            : canWrite
                              ? [{ href: `/invoices/${i.id}/edit`, label: "Edit draft" }]
                              : []),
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
