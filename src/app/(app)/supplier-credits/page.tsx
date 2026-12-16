import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { listSupplierCredits, type SupplierCreditFilter } from "@/lib/purchasing";
import { formatDate } from "@/lib/dates";
import {
  Amount,
  btn,
  Card,
  SupplierCreditStatusBadge,
  EmptyState,
  ExportLink,
  input,
  PageHeader,
  td,
  tdRight,
  th,
  thRight,
} from "@/components/ui";

export const metadata = { title: "Supplier credit notes" };

const FILTERS: Array<{ key: SupplierCreditFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "draft", label: "Drafts" },
  { key: "posted", label: "Posted" },
  { key: "unused", label: "Unused credit" },
  { key: "void", label: "Void" },
];

function query(filter: SupplierCreditFilter, q: string) {
  const params = new URLSearchParams();
  if (filter !== "all") params.set("status", filter);
  if (q) params.set("q", q);
  const s = params.toString();
  return s ? `?${s}` : "";
}

export default async function SupplierCreditsPage({ searchParams }: PageProps<"/supplier-credits">) {
  const { db, companyId, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const filter = FILTERS.find((f) => f.key === sp.status)?.key ?? "all";
  const q = typeof sp.q === "string" ? sp.q.slice(0, 100) : "";
  const rows = await listSupplierCredits(db, companyId, { filter, search: q });

  return (
    <>
      <PageHeader
        title="Supplier credit notes"
        subtitle="Credit notes received from suppliers for returns, discounts and mistakes. Start from the bill to credit it."
        actions={
          <>
            <ExportLink href={`/export/supplier-credits${query(filter, q)}`} />
            {canWrite && (
              <Link href="/supplier-credits/new" className={btn.primary}>
                New credit note
              </Link>
            )}
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <Link
              key={f.key}
              href={`/supplier-credits${query(f.key, q)}`}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                filter === f.key ? "bg-neutral-100 text-neutral-950" : "text-neutral-500 hover:text-neutral-950"
              }`}
            >
              {f.label}
            </Link>
          ))}
        </div>
        <form action="/supplier-credits" className="flex gap-2">
          {filter !== "all" && <input type="hidden" name="status" value={filter} />}
          <input
            type="search"
            name="q"
            defaultValue={q}
            placeholder="Search number, supplier, their number"
            aria-label="Search supplier credit notes"
            className={`${input} w-72`}
          />
          <button type="submit" className={btn.secondary}>
            Search
          </button>
        </form>
      </div>

      <Card className="overflow-x-auto">
        {rows.length === 0 ? (
          <EmptyState title={q || filter !== "all" ? "No supplier credit notes match" : "No supplier credit notes yet"}>
            {!q && filter === "all" && "Open a posted bill and choose Credit note when the supplier credits part of it."}
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Credit note</th>
                <th className={th}>Supplier</th>
                <th className={th}>Date</th>
                <th className={th}>Bill</th>
                <th className={th}>Status</th>
                <th className={thRight}>Total</th>
                <th className={thRight}>Unused</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {rows.map((c) => (
                <tr key={c.id} className="hover:bg-neutral-50">
                  <td className={td}>
                    <Link href={`/supplier-credits/${c.id}`} className="font-medium text-navy-800 hover:underline">
                      {c.label}
                    </Link>
                    {c.supplierReference && <div className="text-xs text-neutral-500">{c.supplierReference}</div>}
                  </td>
                  <td className={td}>{c.supplierName}</td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(c.creditDate)}</td>
                  <td className={td}>
                    {c.billId && (
                      <Link href={`/bills/${c.billId}`} className="hover:underline">
                        {c.billLabel}
                      </Link>
                    )}
                  </td>
                  <td className={td}>
                    <SupplierCreditStatusBadge status={c.status} unused={c.unused} />
                  </td>
                  <td className={tdRight}>
                    <Amount currency={c.currency} value={c.total} className={c.status === "void" ? "text-neutral-400 line-through" : ""} />
                  </td>
                  <td className={tdRight}>{c.status === "posted" && <Amount currency={c.currency} value={c.unused} blankZero />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
