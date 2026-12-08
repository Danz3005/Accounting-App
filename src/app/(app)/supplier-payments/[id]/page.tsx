import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { PAYMENT_METHOD_LABELS } from "@/lib/invoicing/payments";
import { getSupplierPayment } from "@/lib/purchasing";
import { voidSupplierPaymentAction } from "@/app/actions/purchasing";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso } from "@/lib/dates";
import { formatRate } from "@/lib/currency/convert";
import { formatMoney, inCurrency, money, sum } from "@/lib/money";
import { Amount, Badge, Card, PageHeader, td, tdRight, th, thRight } from "@/components/ui";
import { VoidForm } from "@/components/void-form";

export const metadata = { title: "Supplier payment" };

export default async function SupplierPaymentPage({ params }: PageProps<"/supplier-payments/[id]">) {
  const { db, companyId, company } = await ledgerContext();
  const id = parseId((await params).id);
  const p = await orNotFound(getSupplierPayment(db, companyId, id));
  const today = todayIso();

  return (
    <>
      <PageHeader
        back={{ href: "/supplier-payments", label: "Supplier payments" }}
        title={
          <span className="flex items-center gap-3">
            Supplier payment {p.label}
            {p.status === "void" ? <Badge>Void</Badge> : <Badge tone="green">Posted</Badge>}
          </span>
        }
        subtitle={`${p.supplierName} · ${inCurrency(p.amount, p.currency)}`}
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
        <dl className="grid grid-cols-1 gap-4 p-4 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Supplier</dt>
            <dd className="mt-0.5">
              <Link href={`/suppliers/${p.supplierId}`} className="hover:underline">
                {p.supplierName}
              </Link>
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Date paid</dt>
            <dd className="mt-0.5">{formatDate(p.paymentDate)}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Paid from</dt>
            <dd className="mt-0.5">
              {p.paidFromAccount.code} · {p.paidFromAccount.name}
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
        {p.currency && (
          <dl className="grid grid-cols-1 gap-4 border-t border-slate-200 p-4 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-xs uppercase tracking-wide text-slate-500">Exchange rate</dt>
              <dd className="mt-0.5 tabular-nums">
                1 {p.currency} = {formatRate(p.exchangeRate)} {company.baseCurrency}
              </dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-slate-500">Paid in {company.baseCurrency}</dt>
              <dd className="mt-0.5 tabular-nums">{formatMoney(p.baseAmount)}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs uppercase tracking-wide text-slate-500">Exchange gain / (loss)</dt>
              <dd className="mt-0.5">
                <Amount value={sum(p.allocations.map((a) => money(a.baseAmount))).minus(p.baseAmount).toFixed(4)} />{" "}
                <span className="text-xs text-slate-500">
                  the value the bills were booked at, less what this payment cost
                </span>
              </dd>
            </div>
          </dl>
        )}
        {p.notes && <p className="whitespace-pre-line border-t border-slate-200 px-4 py-3 text-sm text-slate-600">{p.notes}</p>}
      </Card>

      <Card className="overflow-x-auto">
        <h2 className="border-b border-slate-200 px-4 py-3 text-sm font-semibold">Applied to</h2>
        <table className="w-full">
          <thead className="bg-slate-50">
            <tr>
              <th className={th}>Bill</th>
              <th className={th}>Bill date</th>
              <th className={thRight}>Bill total</th>
              <th className={thRight}>Applied</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {p.allocations.map((a) => (
              <tr key={a.billId}>
                <td className={td}>
                  <Link href={`/bills/${a.billId}`} className="font-medium hover:underline">
                    {a.label}
                  </Link>
                  {a.supplierReference && <div className="text-xs text-slate-500">{a.supplierReference}</div>}
                </td>
                <td className={`${td} whitespace-nowrap`}>{formatDate(a.billDate)}</td>
                <td className={tdRight}>
                  <Amount currency={p.currency} value={a.billTotal} />
                </td>
                <td className={tdRight}>
                  <Amount currency={p.currency} value={a.amount} />
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-slate-200">
            <tr>
              <td colSpan={3} className={`${tdRight} font-semibold`}>
                Amount paid
              </td>
              <td className={`${tdRight} font-semibold`}>
                <Amount currency={p.currency} value={p.amount} />
              </td>
            </tr>
          </tfoot>
        </table>
      </Card>

      {p.status === "posted" && (
        <Card className="mt-6 p-4">
          <h2 className="text-sm font-semibold">Void this payment</h2>
          <p className="mb-3 mt-1 text-sm text-slate-500">
            Payments cannot be edited or deleted. Voiding posts a reversing entry and the bills become unpaid again.
          </p>
          <VoidForm
            action={voidSupplierPaymentAction.bind(null, p.id)}
            defaultDate={today < p.paymentDate ? p.paymentDate : today}
            buttonLabel="Void payment"
            confirm="Void this payment? A reversing entry is posted and the bills become unpaid again."
          />
        </Card>
      )}
    </>
  );
}
