import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { getRefund, PAYMENT_METHOD_LABELS } from "@/lib/invoicing";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso } from "@/lib/dates";
import { formatRate } from "@/lib/currency/convert";
import { formatMoney, money } from "@/lib/money";
import { voidRefundAction } from "@/app/actions/credits";
import { VoidForm } from "@/components/void-form";
import { Amount, Badge, Card, PageHeader } from "@/components/ui";

export const metadata = { title: "Refund" };

export default async function RefundPage({ params }: PageProps<"/refunds/[id]">) {
  const { db, companyId, company, canWrite } = await ledgerContext();
  const id = parseId((await params).id);
  const r = await orNotFound(getRefund(db, companyId, id));
  const today = todayIso();
  const sourceHref = r.source.type === "payment" ? `/payments/${r.source.id}` : `/credit-notes/${r.source.id}`;

  return (
    <>
      <PageHeader
        back={{ href: "/refunds", label: "Refunds" }}
        title={
          <span className="flex items-center gap-3">
            Refund {r.label}
            {r.status === "void" ? <Badge>Void</Badge> : <Badge tone="green">Posted</Badge>}
          </span>
        }
        subtitle={`${r.customerName} · ${r.currency ?? company.baseCurrency} ${formatMoney(r.amount)}`}
      />

      <div className="mb-4 rounded-md border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
        {r.journalEntry && (
          <>
            Posted as{" "}
            <Link href={`/journal/${r.journalEntry.id}`} className="font-medium underline">
              entry #{r.journalEntry.entryNumber}
            </Link>
            {` on ${r.createdAt.toLocaleString("en-US")}`}
            {r.createdByName && ` by ${r.createdByName}`}.
          </>
        )}
        {r.voidEntry && (
          <>
            {" "}Voided by{" "}
            <Link href={`/journal/${r.voidEntry.id}`} className="font-medium underline">
              entry #{r.voidEntry.entryNumber}
            </Link>
            {r.voidedAt && ` on ${r.voidedAt.toLocaleString("en-US")}`}
            {r.voidedByName && ` by ${r.voidedByName}`}.
          </>
        )}
      </div>

      <Card>
        <dl className="grid grid-cols-1 gap-4 p-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Customer</dt>
            <dd className="mt-0.5">
              <Link href={`/customers/${r.customerId}`} className="hover:underline">
                {r.customerName}
              </Link>
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Credit from</dt>
            <dd className="mt-0.5">
              <Link href={sourceHref} className="font-medium hover:underline">
                {r.source.type === "payment" ? "Payment" : "Credit note"} {r.source.label}
              </Link>
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Amount refunded</dt>
            <dd className="mt-0.5 font-semibold tabular-nums">
              {r.currency ?? company.baseCurrency} {formatMoney(r.amount)}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Date paid</dt>
            <dd className="mt-0.5">{formatDate(r.refundDate)}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Paid from</dt>
            <dd className="mt-0.5">
              {r.paidFromAccount.code} · {r.paidFromAccount.name}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Method / reference</dt>
            <dd className="mt-0.5">
              {PAYMENT_METHOD_LABELS[r.method]}
              {r.reference && ` · ${r.reference}`}
            </dd>
          </div>
        </dl>
        {r.currency && (
          <dl className="grid grid-cols-1 gap-4 border-t border-slate-200 p-4 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs uppercase tracking-wide text-slate-500">Exchange rate</dt>
              <dd className="mt-0.5 tabular-nums">
                1 {r.currency} = {formatRate(r.exchangeRate)} {company.baseCurrency}
              </dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-slate-500">Paid out in {company.baseCurrency}</dt>
              <dd className="mt-0.5 tabular-nums">{formatMoney(r.baseAmount)}</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-wide text-slate-500">Exchange gain / (loss)</dt>
              <dd className="mt-0.5">
                <Amount value={money(r.sourceBaseAmount).minus(r.baseAmount).toFixed(4)} />{" "}
                <span className="text-xs text-slate-500">against the rate the credit was booked at</span>
              </dd>
            </div>
          </dl>
        )}
        {r.notes && <p className="whitespace-pre-line border-t border-slate-200 px-4 py-3 text-sm text-slate-600">{r.notes}</p>}
      </Card>

      {r.status === "posted" && canWrite && (
        <Card className="mt-6 p-4">
          <h2 className="text-sm font-semibold">Void this refund</h2>
          <p className="mt-1 text-sm text-slate-500">
            Refunds cannot be edited or deleted. Voiding posts a reversing entry and the credit is available again.
          </p>
          <VoidForm
            action={voidRefundAction.bind(null, r.id)}
            defaultDate={today < r.refundDate ? r.refundDate : today}
            buttonLabel="Void refund"
            confirm="Void this refund? A reversing entry is posted and the credit becomes available again."
          />
        </Card>
      )}
    </>
  );
}
