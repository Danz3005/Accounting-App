import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { importedMessage } from "@/lib/imports/fields";
import { invoiceStats, listInvoices, type InvoiceFilter } from "@/lib/invoicing";
import { formatDate, todayIso } from "@/lib/dates";
import { Amount, btn, Card, EmptyState, ExportLink, input, InvoiceStatusBadge, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Invoices" };

const FILTERS: Array<{ key: InvoiceFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "draft", label: "Drafts" },
  { key: "issued", label: "Issued" },
  { key: "unpaid", label: "Unpaid" },
  { key: "paid", label: "Paid" },
  { key: "overdue", label: "Overdue" },
  { key: "void", label: "Void" },
];

function href(filter: InvoiceFilter, q: string) {
  const params = new URLSearchParams();
  if (filter !== "all") params.set("status", filter);
  if (q) params.set("q", q);
  const s = params.toString();
  return s ? `/invoices?${s}` : "/invoices";
}

export default async function InvoicesPage({ searchParams }: PageProps<"/invoices">) {
  const { db, companyId, company, multiCurrency, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const filter = FILTERS.find((f) => f.key === sp.status)?.key ?? "all";
  const q = typeof sp.q === "string" ? sp.q.slice(0, 100) : "";
  const imported = importedMessage("invoices", sp);
  const today = todayIso();
  const [rows, stats] = await Promise.all([
    listInvoices(db, companyId, { filter, search: q, today }),
    invoiceStats(db, companyId, today),
  ]);

  return (
    <>
      <PageHeader
        title="Invoices"
        subtitle="Draft, issue and keep every invoice you send."
        actions={
          <>
            <ExportLink href={`/export/invoices${href(filter, q).replace(/^\/invoices/, "")}`} />
            <ExportLink
              href={`/export/invoice-lines${href(filter, q).replace(/^\/invoices/, "")}`}
              label="Export lines"
              title="One row per line, in the columns Import CSV reads. Void invoices are left out."
            />
            <Link href="/invoices/settings" className={btn.secondary}>
              Settings
            </Link>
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
      {imported && (
        <p role="status" className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {imported}
        </p>
      )}

      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card className="p-4">
          <div className="text-xs font-medium text-neutral-500">
            Outstanding{multiCurrency ? ` (${company.baseCurrency})` : ""}
          </div>
          <div className="mt-1 text-lg font-semibold">
            <Amount value={stats.outstanding} />
          </div>
          <div className="text-xs text-neutral-500">
            {stats.outstandingCount} unpaid invoice{stats.outstandingCount === 1 ? "" : "s"}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs font-medium text-neutral-500">
            Overdue{multiCurrency ? ` (${company.baseCurrency})` : ""}
          </div>
          <div className={`mt-1 text-lg font-semibold ${stats.overdueCount ? "text-red-700" : ""}`}>
            <Amount value={stats.overdue} />
          </div>
          <div className="text-xs text-neutral-500">
            {stats.overdueCount} past due date
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs font-medium text-neutral-500">Drafts</div>
          <div className="mt-1 text-lg font-semibold">{stats.drafts}</div>
          <div className="text-xs text-neutral-500">not yet issued</div>
        </Card>
      </div>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <Link
              key={f.key}
              href={href(f.key, q)}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                filter === f.key ? "bg-neutral-100 text-neutral-950" : "text-neutral-500 hover:text-neutral-950"
              }`}
            >
              {f.label}
            </Link>
          ))}
        </div>
        <form action="/invoices" className="flex gap-2">
          {filter !== "all" && <input type="hidden" name="status" value={filter} />}
          <input
            type="search"
            name="q"
            defaultValue={q}
            placeholder="Search number, customer, reference"
            aria-label="Search invoices"
            className={`${input} w-72`}
          />
          <button type="submit" className={btn.secondary}>
            Search
          </button>
        </form>
      </div>

      <Card>
        {rows.length === 0 ? (
          <EmptyState title={q || filter !== "all" ? "No invoices match" : "No invoices yet"}>
            {!q && filter === "all" && canWrite && (
              <Link href="/invoices/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
                Create your first invoice
              </Link>
            )}
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Invoice</th>
                <th className={th}>Customer</th>
                <th className={th}>Issued</th>
                <th className={th}>Due</th>
                <th className={th}>Status</th>
                <th className={thRight}>Total</th>
                <th className={thRight}>Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {rows.map((i) => (
                <tr key={i.id} className="hover:bg-neutral-50">
                  <td className={td}>
                    <Link href={`/invoices/${i.id}`} className="font-medium text-navy-800 hover:underline">
                      {i.label}
                    </Link>
                    {i.reference && <div className="text-xs text-neutral-500">{i.reference}</div>}
                  </td>
                  <td className={td}>{i.customerName}</td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(i.issueDate)}</td>
                  <td className={`${td} whitespace-nowrap ${i.overdue ? "font-medium text-red-700" : ""}`}>
                    {formatDate(i.dueDate)}
                  </td>
                  <td className={td}>
                    <InvoiceStatusBadge status={i.status} overdue={i.overdue} total={i.total} balance={i.balance} />
                  </td>
                  <td className={tdRight}>
                    <Amount value={i.total} currency={i.currency} className={i.status === "void" ? "text-neutral-400 line-through" : ""} />
                  </td>
                  <td className={tdRight}>
                    {i.status === "issued" && <Amount value={i.balance} currency={i.currency} blankZero />}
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
