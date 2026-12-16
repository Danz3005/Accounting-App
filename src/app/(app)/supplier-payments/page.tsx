import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { PAYMENT_METHOD_LABELS } from "@/lib/invoicing/payments";
import { listSupplierPayments } from "@/lib/purchasing";
import { formatDate } from "@/lib/dates";
import { Amount, Badge, btn, Card, EmptyState, ExportLink, input, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Supplier payments" };

export default async function SupplierPaymentsPage({ searchParams }: PageProps<"/supplier-payments">) {
  const { db, companyId, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 100) : "";
  const payments = await listSupplierPayments(db, companyId, { search: q });

  return (
    <>
      <PageHeader
        title="Supplier payments"
        subtitle="Money paid to suppliers, applied to their bills."
        actions={
          <>
            <ExportLink href={`/export/supplier-payments${q ? `?q=${encodeURIComponent(q)}` : ""}`} />
            {canWrite && (
              <Link href="/supplier-payments/new" className={btn.primary}>
                Pay supplier
              </Link>
            )}
          </>
        }
      />
      <form action="/supplier-payments" className="mb-4 flex gap-2">
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Search number, supplier, reference"
          aria-label="Search supplier payments"
          className={`${input} w-72`}
        />
        <button type="submit" className={btn.secondary}>
          Search
        </button>
      </form>
      <Card className="overflow-x-auto">
        {payments.length === 0 ? (
          <EmptyState title={q ? "No payments match" : "No payments yet"}>
            {!q && canWrite && (
              <Link href="/supplier-payments/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
                Record your first supplier payment
              </Link>
            )}
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Payment</th>
                <th className={th}>Date</th>
                <th className={th}>Supplier</th>
                <th className={th}>Method</th>
                <th className={th}>Reference</th>
                <th className={thRight}>Amount</th>
                <th className={thRight} title="Not applied to a bill or refunded: supplier credit">
                  Unused
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {payments.map((p) => (
                <tr key={p.id} className="hover:bg-neutral-50">
                  <td className={td}>
                    <Link href={`/supplier-payments/${p.id}`} className="font-medium text-navy-800 hover:underline">
                      {p.label}
                    </Link>
                    {p.status === "void" && (
                      <span className="ml-2">
                        <Badge>Void</Badge>
                      </span>
                    )}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(p.paymentDate)}</td>
                  <td className={td}>{p.supplierName}</td>
                  <td className={`${td} text-neutral-500`}>{PAYMENT_METHOD_LABELS[p.method]}</td>
                  <td className={`${td} text-neutral-500`}>{p.reference}</td>
                  <td className={tdRight}>
                    <Amount currency={p.currency} value={p.amount} className={p.status === "void" ? "text-neutral-400 line-through" : ""} />
                  </td>
                  <td className={tdRight}>{p.status === "posted" && <Amount currency={p.currency} value={p.unused} blankZero />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
