import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { PAYMENT_METHOD_LABELS } from "@/lib/invoicing/payments";
import { getSupplierPayment } from "@/lib/purchasing";
import { voidSupplierPaymentAction } from "@/app/actions/purchasing";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso, formatDateTime } from "@/lib/dates";
import { formatRate } from "@/lib/currency/convert";
import { formatMoney, inCurrency, money, sum } from "@/lib/money";
import { Amount, Badge, btn, Card, PageHeader, td, tdRight, th, thRight, rowClickable, rowLink, BoxTitle } from "@/components/ui";
import { VoidForm } from "@/components/void-form";

export const metadata = { title: "Supplier payment" };

export default async function SupplierPaymentPage({ params }: PageProps<"/supplier-payments/[id]">) {
  const { db, companyId, company, canWrite } = await ledgerContext();
  const id = parseId((await params).id);
  const p = await orNotFound(getSupplierPayment(db, companyId, id));
  const today = todayIso();
  const hasCredit = p.status === "posted" && money(p.unusedCredit).gt(0);
  const postedRefunds = p.refunds.filter((r) => r.status === "posted");
  // Foreign payments: what the bills it settled were booked at, less what the money cost.
  const exchangeGain = sum(p.allocations.map((a) => money(a.baseAmount).minus(a.sourceBaseAmount)));

  return (
    <>
      <PageHeader
        back={{ href: "/supplier-payments", label: "Supplier payments" }}
        title={
          <span className="flex items-center gap-3">
            Supplier payment {p.label}
            {p.status === "void" ? <Badge>Void</Badge> : <Badge tone="ok">Posted</Badge>}
          </span>
        }
        subtitle={`${p.supplierName} · ${inCurrency(p.amount, p.currency)}`}
        actions={
          hasCredit && canWrite && (
            <>
              <Link href={`/supplier-refunds/new?source=payment:${p.id}`} className={btn.secondary}>
                Record refund
              </Link>
              <Link href={`/suppliers/${p.supplierId}/apply-credit?source=payment:${p.id}`} className={btn.primary}>
                Apply credit
              </Link>
            </>
          )
        }
      />
      {hasCredit && (
        <div className="mb-4 rounded-md border border-navy-200 bg-navy-50 px-4 py-3 text-sm text-navy-900">
          {inCurrency(p.unusedCredit, p.currency)} of this payment is not applied to any bill. It is held as supplier credit
          (in Accounts Payable) until you apply it to a bill or the supplier refunds it.
        </div>
      )}

      <div className="mb-4 rounded-md border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-700">
        {p.journalEntry && (
          <>
            Posted as{" "}
            <Link href={`/journal/${p.journalEntry.id}`} className="font-medium underline">
              entry #{p.journalEntry.entryNumber}
            </Link>
            {` on ${formatDateTime(p.createdAt)}`}
            {p.createdByName && ` by ${p.createdByName}`}.
          </>
        )}
        {p.voidEntry && (
          <>
            {" "}Voided by{" "}
            <Link href={`/journal/${p.voidEntry.id}`} className="font-medium underline">
              entry #{p.voidEntry.entryNumber}
            </Link>
            {p.voidedAt && ` on ${formatDateTime(p.voidedAt)}`}
            {p.voidedByName && ` by ${p.voidedByName}`}.
          </>
        )}
      </div>

      <BoxTitle>Details</BoxTitle>
      <Card className="mb-6">
        <dl className="grid grid-cols-1 gap-4 p-4 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-[13px] text-slate-600">Supplier</dt>
            <dd className="mt-0.5">
              <Link href={`/suppliers/${p.supplierId}`} className="hover:underline">
                {p.supplierName}
              </Link>
            </dd>
          </div>
          <div>
            <dt className="text-[13px] text-slate-600">Date paid</dt>
            <dd className="mt-0.5">{formatDate(p.paymentDate)}</dd>
          </div>
          <div>
            <dt className="text-[13px] text-slate-600">Paid from</dt>
            <dd className="mt-0.5">
              {p.paidFromAccount.code} · {p.paidFromAccount.name}
            </dd>
          </div>
          <div>
            <dt className="text-[13px] text-slate-600">Method / reference</dt>
            <dd className="mt-0.5">
              {PAYMENT_METHOD_LABELS[p.method]}
              {p.reference && ` · ${p.reference}`}
            </dd>
          </div>
        </dl>
        {p.currency && (
          <dl className="grid grid-cols-1 gap-4 border-t border-neutral-200 p-4 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-[13px] text-slate-600">Exchange rate</dt>
              <dd className="mt-0.5 tabular-nums">
                1 {p.currency} = {formatRate(p.exchangeRate)} {company.baseCurrency}
              </dd>
            </div>
            <div>
              <dt className="text-[13px] text-slate-600">Paid in {company.baseCurrency}</dt>
              <dd className="mt-0.5 tabular-nums">{formatMoney(p.baseAmount)}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-[13px] text-slate-600">Exchange gain / (loss)</dt>
              <dd className="mt-0.5">
                <Amount value={exchangeGain.toFixed(4)} />{" "}
                <span className="text-xs text-neutral-500">
                  the value the bills were booked at, less what paying them cost
                </span>
              </dd>
            </div>
          </dl>
        )}
        {p.notes && <p className="whitespace-pre-line border-t border-neutral-200 px-4 py-3 text-sm text-neutral-600">{p.notes}</p>}
      </Card>

      <Card className="overflow-x-auto">
        <h2 className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">Applied to</h2>
        <table className="w-full">
          <thead className="border-b border-slate-200">
            <tr>
              <th className={th}>Bill</th>
              <th className={th}>Applied on</th>
              <th className={thRight}>Bill total</th>
              <th className={thRight}>Amount</th>
              {p.currency && <th className={thRight}>Gain / (loss) in {company.baseCurrency}</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {p.allocations.map((a, i) => (
              <tr key={i} className={rowClickable}>
                <td className={td}>
                  <Link href={`/bills/${a.billId}`} className={`font-medium hover:underline ${rowLink}`}>
                    {a.label}
                  </Link>
                  {a.supplierReference && <div className="text-xs text-neutral-500">{a.supplierReference}</div>}
                </td>
                <td className={`${td} whitespace-nowrap`}>{formatDate(a.appliedDate)}</td>
                <td className={tdRight}>
                  <Amount currency={p.currency} value={a.billTotal} />
                </td>
                <td className={tdRight}>
                  <Amount currency={p.currency} value={a.amount} />
                </td>
                {p.currency && (
                  <td className={tdRight}>
                    <Amount value={money(a.baseAmount).minus(a.sourceBaseAmount).toFixed(4)} />
                  </td>
                )}
              </tr>
            ))}
            {p.refunds.map((r) => (
              <tr key={`r${r.id}`} className={rowClickable}>
                <td className={td}>
                  Refunded as{" "}
                  <Link href={`/supplier-refunds/${r.id}`} className={`font-medium hover:underline ${rowLink}`}>
                    {r.label}
                  </Link>
                  {r.status === "void" && (
                    <span className="ml-2">
                      <Badge>Void</Badge>
                    </span>
                  )}
                </td>
                <td className={`${td} whitespace-nowrap`}>{formatDate(r.refundDate)}</td>
                <td className={tdRight} />
                <td className={tdRight}>
                  <Amount currency={p.currency} value={r.amount} className={r.status === "void" ? "text-neutral-400 line-through" : ""} />
                </td>
                {p.currency && <td className={tdRight} />}
              </tr>
            ))}
            {p.allocations.length === 0 && p.refunds.length === 0 && (
              <tr>
                <td colSpan={p.currency ? 5 : 4} className={`${td} text-neutral-500`}>
                  Not applied to any bill yet.
                </td>
              </tr>
            )}
          </tbody>
          <tfoot className="border-t border-neutral-200">
            {p.status === "posted" && (
              <tr>
                <td colSpan={3} className={`${tdRight} text-neutral-500`}>
                  Unused credit
                </td>
                <td className={tdRight}>
                  <Amount currency={p.currency} value={p.unusedCredit} />
                </td>
                {p.currency && <td className={tdRight} />}
              </tr>
            )}
            <tr>
              <td colSpan={3} className={`${tdRight} font-semibold`}>
                Amount paid
              </td>
              <td className={`${tdRight} font-semibold`}>
                <Amount currency={p.currency} value={p.amount} />
              </td>
              {p.currency && (
                <td className={`${tdRight} font-semibold`}>
                  <Amount value={exchangeGain.toFixed(4)} />
                </td>
              )}
            </tr>
          </tfoot>
        </table>
      </Card>

      {p.status === "posted" && canWrite && (
        <Card className="mt-6 p-4">
          <h2 className="text-sm font-semibold">Void this payment</h2>
          {postedRefunds.length > 0 ? (
            <p className="mt-1 text-sm text-neutral-500">
              {inCurrency(p.refunded, p.currency)} of this payment was refunded. To void the payment, void its refunds first.
            </p>
          ) : (
            <>
              <p className="mb-3 mt-1 text-sm text-neutral-500">
                Payments cannot be edited or deleted. Voiding posts a reversing entry and the bills become unpaid again.
              </p>
              <VoidForm
                action={voidSupplierPaymentAction.bind(null, p.id)}
                defaultDate={today < p.paymentDate ? p.paymentDate : today}
                buttonLabel="Void payment"
                confirm="Void this payment? A reversing entry is posted and the bills become unpaid again."
              />
            </>
          )}
        </Card>
      )}
    </>
  );
}
