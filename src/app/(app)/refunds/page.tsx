import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { listRefunds, PAYMENT_METHOD_LABELS } from "@/lib/invoicing";
import { formatDate } from "@/lib/dates";
import { Amount, Badge, btn, Card, EmptyState, ExportLink, input, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Refunds" };

export default async function RefundsPage({ searchParams }: PageProps<"/refunds">) {
  const { db, companyId } = await ledgerContext();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.slice(0, 100) : "";
  const refunds = await listRefunds(db, companyId, { search: q });

  return (
    <>
      <PageHeader
        title="Refunds"
        subtitle="Customer credit paid back. Start a refund from the payment or credit note that holds the credit."
        actions={<ExportLink href={`/export/refunds${q ? `?q=${encodeURIComponent(q)}` : ""}`} />}
      />
      <form action="/refunds" className="mb-4 flex gap-2">
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Search number, customer, reference"
          aria-label="Search refunds"
          className={`${input} w-72`}
        />
        <button type="submit" className={btn.secondary}>
          Search
        </button>
      </form>
      <Card className="overflow-x-auto">
        {refunds.length === 0 ? (
          <EmptyState title={q ? "No refunds match" : "No refunds yet"}>
            {!q && "When a customer has unused credit, open the payment or credit note and choose Refund."}
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Refund</th>
                <th className={th}>Date</th>
                <th className={th}>Customer</th>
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
                    <Link href={`/refunds/${r.id}`} className="font-medium text-navy-800 hover:underline">
                      {r.label}
                    </Link>
                    {r.status === "void" && (
                      <span className="ml-2">
                        <Badge>Void</Badge>
                      </span>
                    )}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(r.refundDate)}</td>
                  <td className={td}>{r.customerName}</td>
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
