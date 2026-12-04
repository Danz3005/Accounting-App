import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { getPayment, PAYMENT_METHOD_LABELS } from "@/lib/invoicing";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { Amount, Badge, Card, PageHeader, td, tdRight, th, thRight } from "@/components/ui";
import { VoidPaymentForm } from "./void-payment-form";

export const metadata = { title: "Payment" };

export default async function PaymentPage({ params }: PageProps<"/payments/[id]">) {
  const { db, companyId } = await ledgerContext();
  const id = parseId((await params).id);
  const p = await orNotFound(getPayment(db, companyId, id));
  const today = todayIso();

  return (
    <>
      <PageHeader
        back={{ href: "/payments", label: "Payments" }}
        title={
          <span className="flex items-center gap-3">
            Payment {p.label}
            {p.status === "void" ? <Badge>Void</Badge> : <Badge tone="green">Posted</Badge>}
          </span>
        }
        subtitle={`${p.customerName} · ${formatMoney(p.amount)}`}
      />

      <div className="mb-4 rounded-md border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
        {p.journalEntry && (
          <>
            Posted as{" "}
            <Link href={`/journal/${p.journalEntry.id}`} className="font-medium underline">
              entry #{p.journalEntry.entryNumber}
            </Link>
            {` on ${p.createdAt.toLocaleString("en-US")}`}
            {p.createdByName && ` by ${p.createdByName}`}.
          </>
        )}
        {p.voidEntry && (
          <>
            {" "}Voided by{" "}
            <Link href={`/journal/${p.voidEntry.id}`} className="font-medium underline">
              entry #{p.voidEntry.entryNumber}
            </Link>
            {p.voidedAt && ` on ${p.voidedAt.toLocaleString("en-US")}`}
            {p.voidedByName && ` by ${p.voidedByName}`}.
          </>
        )}
      </div>

      <Card className="mb-6">
        <dl className="grid gap-4 p-4 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Customer</dt>
            <dd className="mt-0.5">
              <Link href={`/customers/${p.customerId}`} className="hover:underline">
                {p.customerName}
              </Link>
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Date received</dt>
            <dd className="mt-0.5">{formatDate(p.paymentDate)}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Deposited to</dt>
            <dd className="mt-0.5">
              {p.depositAccount.code} · {p.depositAccount.name}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Method / reference</dt>
            <dd className="mt-0.5">
              {PAYMENT_METHOD_LABELS[p.method]}
              {p.reference && ` · ${p.reference}`}
            </dd>
          </div>
        </dl>
        {p.notes && <p className="whitespace-pre-line border-t border-slate-200 px-4 py-3 text-sm text-slate-600">{p.notes}</p>}
      </Card>

      <Card className="overflow-x-auto">
        <h2 className="border-b border-slate-200 px-4 py-3 text-sm font-semibold">Applied to</h2>
        <table className="w-full">
          <thead className="bg-slate-50">
            <tr>
              <th className={th}>Invoice</th>
              <th className={th}>Issued</th>
              <th className={thRight}>Invoice total</th>
              <th className={thRight}>Applied</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {p.allocations.map((a) => (
              <tr key={a.invoiceId}>
                <td className={td}>
                  <Link href={`/invoices/${a.invoiceId}`} className="font-medium hover:underline">
                    {a.label}
                  </Link>
                </td>
                <td className={`${td} whitespace-nowrap`}>{formatDate(a.issueDate)}</td>
                <td className={tdRight}>
                  <Amount value={a.invoiceTotal} />
                </td>
                <td className={tdRight}>
                  <Amount value={a.amount} />
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-slate-200">
            <tr>
              <td colSpan={3} className={`${tdRight} font-semibold`}>
                Amount received
              </td>
              <td className={`${tdRight} font-semibold`}>
                <Amount value={p.amount} />
              </td>
            </tr>
          </tfoot>
        </table>
      </Card>

      {p.status === "posted" && (
        <Card className="mt-6 p-4">
          <h2 className="text-sm font-semibold">Void this payment</h2>
          <p className="mb-3 mt-1 text-sm text-slate-500">
            Payments cannot be edited or deleted. Voiding posts a reversing entry and the invoices become unpaid again.
          </p>
          <VoidPaymentForm paymentId={p.id} defaultDate={today < p.paymentDate ? p.paymentDate : today} />
        </Card>
      )}
    </>
  );
}
