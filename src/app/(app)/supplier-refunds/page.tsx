import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { PAYMENT_METHOD_LABELS } from "@/lib/invoicing/payments";
import { listSupplierRefunds } from "@/lib/purchasing";
import { formatDate } from "@/lib/dates";
import { Amount, Badge, btn, Card, EmptyState, ExportLink, input, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Supplier refunds" };

export default async function SupplierRefundsPage({ searchParams }: PageProps<"/supplier-refunds">) {
  const { db, companyId } = await ledgerContext();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 100) : "";
  const refunds = await listSupplierRefunds(db, companyId, { search: q });

  return (
    <>
      <PageHeader
        title="Supplier refunds"
        subtitle="Supplier credit paid back to you. Start a refund from the supplier payment or credit note that holds the credit."
        actions={<ExportLink href={`/export/supplier-refunds${q ? `?q=${encodeURIComponent(q)}` : ""}`} />}
      />
      <form action="/supplier-refunds" className="mb-4 flex gap-2">
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Search number, supplier, reference"
          aria-label="Search supplier refunds"
          className={`${input} w-72`}
        />
        <button type="submit" className={btn.secondary}>
          Search
        </button>
      </form>
      <Card className="overflow-x-auto">
        {refunds.length === 0 ? (
          <EmptyState title={q ? "No supplier refunds match" : "No supplier refunds yet"}>
            {!q && "When a supplier owes you credit and pays it back, open the supplier payment or credit note and choose Record refund."}
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Refund</th>
                <th className={th}>Date</th>
                <th className={th}>Supplier</th>
                <th className={th}>Credit from</th>
                <th className={th}>Method</th>
                <th className={th}>Reference</th>
                <th className={thRight}>Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {refunds.map((r) => (
                <tr key={r.id} className="hover:bg-neutral-50">
                  <td className={td}>
                    <Link href={`/supplier-refunds/${r.id}`} className="font-medium text-navy-800 hover:underline">
                      {r.label}
                    </Link>
                    {r.status === "void" && (
                      <span className="ml-2">
                        <Badge>Void</Badge>
                      </span>
                    )}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(r.refundDate)}</td>
                  <td className={td}>{r.supplierName}</td>
                  <td className={td}>{r.sourceLabel}</td>
                  <td className={`${td} text-neutral-500`}>{PAYMENT_METHOD_LABELS[r.method]}</td>
                  <td className={`${td} text-neutral-500`}>{r.reference}</td>
                  <td className={tdRight}>
                    <Amount currency={r.currency} value={r.amount} className={r.status === "void" ? "text-neutral-400 line-through" : ""} />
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
