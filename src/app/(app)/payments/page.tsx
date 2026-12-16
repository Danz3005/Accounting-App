import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { listPayments, PAYMENT_METHOD_LABELS } from "@/lib/invoicing";
import { formatDate } from "@/lib/dates";
import { Amount, Badge, btn, Card, EmptyState, ExportLink, input, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Payments" };

export default async function PaymentsPage({ searchParams }: PageProps<"/payments">) {
  const { db, companyId, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 100) : "";
  const payments = await listPayments(db, companyId, { search: q });

  return (
    <>
      <PageHeader
        title="Payments"
        subtitle="Money received from customers, applied to their invoices or held as credit."
        actions={
          <>
            <ExportLink href={`/export/payments${q ? `?q=${encodeURIComponent(q)}` : ""}`} />
            {canWrite && (
              <Link href="/payments/new" className={btn.primary}>
                Record payment
              </Link>
            )}
          </>
        }
      />
      <form action="/payments" className="mb-4 flex gap-2">
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Search number, customer, reference"
          aria-label="Search payments"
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
              <Link href="/payments/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
                Record your first payment
              </Link>
            )}
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Payment</th>
                <th className={th}>Date</th>
                <th className={th}>Customer</th>
                <th className={th}>Method</th>
                <th className={th}>Reference</th>
                <th className={thRight}>Amount</th>
                <th className={thRight}>Unused credit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {payments.map((p) => (
                <tr key={p.id} className="hover:bg-neutral-50">
                  <td className={td}>
                    <Link href={`/payments/${p.id}`} className="font-medium text-navy-800 hover:underline">
                      {p.label}
                    </Link>
                    {p.status === "void" && (
                      <span className="ml-2">
                        <Badge>Void</Badge>
                      </span>
                    )}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(p.paymentDate)}</td>
                  <td className={td}>{p.customerName}</td>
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
