import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { listCreditNotes, type CreditNoteFilter } from "@/lib/invoicing";
import { formatDate } from "@/lib/dates";
import {
  Amount,
  btn,
  Card,
  CreditNoteStatusBadge,
  EmptyState,
  ExportLink,
  input,
  PageHeader,
  td,
  tdRight,
  th,
  thRight,
} from "@/components/ui";

export const metadata = { title: "Credit notes" };

const FILTERS: Array<{ key: CreditNoteFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "draft", label: "Drafts" },
  { key: "issued", label: "Issued" },
  { key: "unused", label: "Unused credit" },
  { key: "void", label: "Void" },
];

function query(filter: CreditNoteFilter, q: string) {
  const params = new URLSearchParams();
  if (filter !== "all") params.set("status", filter);
  if (q) params.set("q", q);
  const s = params.toString();
  return s ? `?${s}` : "";
}

export default async function CreditNotesPage({ searchParams }: PageProps<"/credit-notes">) {
  const { db, companyId, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const filter = FILTERS.find((f) => f.key === sp.status)?.key ?? "all";
  const q = typeof sp.q === "string" ? sp.q.slice(0, 100) : "";
  const rows = await listCreditNotes(db, companyId, { filter, search: q });

  return (
    <>
      <PageHeader
        title="Credit notes"
        subtitle="Credit customers for returns, discounts and mistakes. Start from the invoice to credit it."
        actions={
          <>
            <ExportLink href={`/export/credit-notes${query(filter, q)}`} />
            {canWrite && (
              <Link href="/credit-notes/new" className={btn.primary}>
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
              href={`/credit-notes${query(f.key, q)}`}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                filter === f.key ? "bg-neutral-100 text-neutral-950" : "text-neutral-500 hover:text-neutral-950"
              }`}
            >
              {f.label}
            </Link>
          ))}
        </div>
        <form action="/credit-notes" className="flex gap-2">
          {filter !== "all" && <input type="hidden" name="status" value={filter} />}
          <input
            type="search"
            name="q"
            defaultValue={q}
            placeholder="Search number, customer, reference"
            aria-label="Search credit notes"
            className={`${input} w-72`}
          />
          <button type="submit" className={btn.secondary}>
            Search
          </button>
        </form>
      </div>

      <Card className="overflow-x-auto">
        {rows.length === 0 ? (
          <EmptyState title={q || filter !== "all" ? "No credit notes match" : "No credit notes yet"}>
            {!q && filter === "all" && "Open an issued invoice and choose Credit note to credit or return part of it."}
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Credit note</th>
                <th className={th}>Customer</th>
                <th className={th}>Date</th>
                <th className={th}>Invoice</th>
                <th className={th}>Status</th>
                <th className={thRight}>Total</th>
                <th className={thRight}>Unused</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {rows.map((c) => (
                <tr key={c.id} className="hover:bg-neutral-50">
                  <td className={td}>
                    <Link href={`/credit-notes/${c.id}`} className="font-medium text-navy-800 hover:underline">
                      {c.label}
                    </Link>
                    {c.reference && <div className="text-xs text-neutral-500">{c.reference}</div>}
                  </td>
                  <td className={td}>{c.customerName}</td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(c.issueDate)}</td>
                  <td className={td}>
                    {c.invoiceId && (
                      <Link href={`/invoices/${c.invoiceId}`} className="hover:underline">
                        {c.invoiceLabel}
                      </Link>
                    )}
                  </td>
                  <td className={td}>
                    <CreditNoteStatusBadge status={c.status} unused={c.unused} />
                  </td>
                  <td className={tdRight}>
                    <Amount currency={c.currency} value={c.total} className={c.status === "void" ? "text-neutral-400 line-through" : ""} />
                  </td>
                  <td className={tdRight}>{c.status === "issued" && <Amount currency={c.currency} value={c.unused} blankZero />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
