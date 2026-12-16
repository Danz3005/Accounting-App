import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { formatDate, todayIso } from "@/lib/dates";
import { importedMessage } from "@/lib/imports/fields";
import { billStats, listBills, type BillFilter } from "@/lib/purchasing";
import { Amount, BillStatusBadge, btn, Card, EmptyState, ExportLink, input, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Bills" };

const FILTERS: Array<{ key: BillFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "draft", label: "Drafts" },
  { key: "unpaid", label: "Unpaid" },
  { key: "overdue", label: "Overdue" },
  { key: "paid", label: "Paid" },
  { key: "void", label: "Void" },
];

function href(filter: BillFilter, q: string) {
  const params = new URLSearchParams();
  if (filter !== "all") params.set("status", filter);
  if (q) params.set("q", q);
  const s = params.toString();
  return s ? `/bills?${s}` : "/bills";
}

export default async function BillsPage({ searchParams }: PageProps<"/bills">) {
  const { db, companyId, company, multiCurrency, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const filter = FILTERS.find((f) => f.key === sp.status)?.key ?? "all";
  const q = typeof sp.q === "string" ? sp.q.slice(0, 100) : "";
  const imported = importedMessage("bills", sp);
  const today = todayIso();
  const [rows, stats] = await Promise.all([
    listBills(db, companyId, { filter, search: q, today }),
    billStats(db, companyId, today),
  ]);

  return (
    <>
      <PageHeader
        title="Bills"
        subtitle="What you owe suppliers: their invoices, and stock received on account."
        actions={
          <>
            <ExportLink href={`/export/bills${href(filter, q).replace(/^\/bills/, "")}`} />
            <ExportLink
              href={`/export/bill-lines${href(filter, q).replace(/^\/bills/, "")}`}
              label="Export lines"
              title="One row per line, in the columns Import CSV reads. Void bills are left out."
            />
            <Link href="/bills/settings" className={btn.secondary}>
              Settings
            </Link>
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
      {imported && (
        <p role="status" className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {imported}
        </p>
      )}

      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card className="p-4">
          <div className="text-xs font-medium text-neutral-500">
            You owe{multiCurrency ? ` (${company.baseCurrency})` : ""}
          </div>
          <div className="mt-1 text-lg font-semibold">
            <Amount value={stats.outstanding} />
          </div>
          <div className="text-xs text-neutral-500">
            {stats.outstandingCount} unpaid bill{stats.outstandingCount === 1 ? "" : "s"}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs font-medium text-neutral-500">
            Overdue{multiCurrency ? ` (${company.baseCurrency})` : ""}
          </div>
          <div className={`mt-1 text-lg font-semibold ${stats.overdueCount ? "text-red-700" : ""}`}>
            <Amount value={stats.overdue} />
          </div>
          <div className="text-xs text-neutral-500">{stats.overdueCount} past due date</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs font-medium text-neutral-500">Drafts</div>
          <div className="mt-1 text-lg font-semibold">{stats.drafts}</div>
          <div className="text-xs text-neutral-500">not yet posted</div>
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
        <form action="/bills" className="flex gap-2">
          {filter !== "all" && <input type="hidden" name="status" value={filter} />}
          <input
            type="search"
            name="q"
            defaultValue={q}
            placeholder="Search number, supplier, their invoice no."
            aria-label="Search bills"
            className={`${input} w-72`}
          />
          <button type="submit" className={btn.secondary}>
            Search
          </button>
        </form>
      </div>

      <Card className="overflow-x-auto">
        {rows.length === 0 ? (
          <EmptyState title={q || filter !== "all" ? "No bills match" : "No bills yet"}>
            {!q && filter === "all" && canWrite && (
              <Link href="/bills/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
                Enter your first bill
              </Link>
            )}
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Bill</th>
                <th className={th}>Supplier</th>
                <th className={th}>Date</th>
                <th className={th}>Due</th>
                <th className={th}>Status</th>
                <th className={thRight}>Total</th>
                <th className={thRight}>Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {rows.map((b) => (
                <tr key={b.id} className="hover:bg-neutral-50">
                  <td className={td}>
                    <Link href={`/bills/${b.id}`} className="font-medium text-navy-800 hover:underline">
                      {b.label}
                    </Link>
                    {(b.supplierReference || b.receiptId) && (
                      <div className="text-xs text-neutral-500">
                        {b.supplierReference}
                        {b.receiptId && <>{b.supplierReference ? " · " : ""}stock receipt</>}
                      </div>
                    )}
                  </td>
                  <td className={td}>{b.supplierName}</td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(b.billDate)}</td>
                  <td className={`${td} whitespace-nowrap ${b.overdue ? "font-medium text-red-700" : ""}`}>{formatDate(b.dueDate)}</td>
                  <td className={td}>
                    <BillStatusBadge status={b.status} overdue={b.overdue} total={b.total} balance={b.balance} />
                  </td>
                  <td className={tdRight}>
                    <Amount currency={b.currency} value={b.total} className={b.status === "void" ? "text-neutral-400 line-through" : ""} />
                  </td>
                  <td className={tdRight}>
                    <Amount currency={b.currency} value={b.balance} blankZero />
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
