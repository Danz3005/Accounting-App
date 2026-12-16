import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { PAYMENT_METHOD_LABELS } from "@/lib/invoicing/payments";
import { getSupplierRefund } from "@/lib/purchasing";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso, formatDateTime } from "@/lib/dates";
import { formatRate } from "@/lib/currency/convert";
import { formatMoney, money } from "@/lib/money";
import { voidSupplierRefundAction } from "@/app/actions/supplier-credits";
import { VoidForm } from "@/components/void-form";
import { Amount, Badge, Card, PageHeader, BoxTitle } from "@/components/ui";

export const metadata = { title: "Supplier refund" };

export default async function SupplierRefundPage({ params }: PageProps<"/supplier-refunds/[id]">) {
  const { db, companyId, company, canWrite } = await ledgerContext();
  const id = parseId((await params).id);
  const r = await orNotFound(getSupplierRefund(db, companyId, id));
  const today = todayIso();
  const sourceHref = r.source.type === "payment" ? `/supplier-payments/${r.source.id}` : `/supplier-credits/${r.source.id}`;

  return (
    <>
      <PageHeader
        back={{ href: "/supplier-refunds", label: "Supplier refunds" }}
        title={
          <span className="flex items-center gap-3">
            Supplier refund {r.label}
            {r.status === "void" ? <Badge>Void</Badge> : <Badge tone="ok">Posted</Badge>}
          </span>
        }
        subtitle={`${r.supplierName} · ${r.currency ?? company.baseCurrency} ${formatMoney(r.amount)}`}
      />

      <div className="mb-4 rounded-md border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-700">
        {r.journalEntry && (
          <>
            Posted as{" "}
            <Link href={`/journal/${r.journalEntry.id}`} className="font-medium underline">
              entry #{r.journalEntry.entryNumber}
            </Link>
            {` on ${formatDateTime(r.createdAt)}`}
            {r.createdByName && ` by ${r.createdByName}`}.
          </>
        )}
        {r.voidEntry && (
          <>
            {" "}Voided by{" "}
            <Link href={`/journal/${r.voidEntry.id}`} className="font-medium underline">
              entry #{r.voidEntry.entryNumber}
            </Link>
            {r.voidedAt && ` on ${formatDateTime(r.voidedAt)}`}
            {r.voidedByName && ` by ${r.voidedByName}`}.
          </>
        )}
      </div>

      <BoxTitle>Details</BoxTitle>
      <Card>
        <dl className="grid grid-cols-1 gap-4 p-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-[13px] text-slate-600">Supplier</dt>
            <dd className="mt-0.5">
              <Link href={`/suppliers/${r.supplierId}`} className="hover:underline">
                {r.supplierName}
              </Link>
            </dd>
          </div>
          <div>
            <dt className="text-[13px] text-slate-600">Credit from</dt>
            <dd className="mt-0.5">
              <Link href={sourceHref} className="font-medium hover:underline">
                {r.source.type === "payment" ? "Supplier payment" : "Supplier credit note"} {r.source.label}
              </Link>
            </dd>
          </div>
          <div>
            <dt className="text-[13px] text-slate-600">Amount received</dt>
            <dd className="mt-0.5 font-semibold tabular-nums">
              {r.currency ?? company.baseCurrency} {formatMoney(r.amount)}
            </dd>
          </div>
          <div>
            <dt className="text-[13px] text-slate-600">Date received</dt>
            <dd className="mt-0.5">{formatDate(r.refundDate)}</dd>
          </div>
          <div>
            <dt className="text-[13px] text-slate-600">Paid into</dt>
            <dd className="mt-0.5">
              {r.depositAccount.code} · {r.depositAccount.name}
            </dd>
          </div>
          <div>
            <dt className="text-[13px] text-slate-600">Method / reference</dt>
            <dd className="mt-0.5">
              {PAYMENT_METHOD_LABELS[r.method]}
              {r.reference && ` · ${r.reference}`}
            </dd>
          </div>
        </dl>
        {r.currency && (
          <dl className="grid grid-cols-1 gap-4 border-t border-neutral-200 p-4 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-[13px] text-slate-600">Exchange rate</dt>
              <dd className="mt-0.5 tabular-nums">
                1 {r.currency} = {formatRate(r.exchangeRate)} {company.baseCurrency}
              </dd>
            </div>
            <div>
              <dt className="text-[13px] text-slate-600">Received in {company.baseCurrency}</dt>
              <dd className="mt-0.5 tabular-nums">{formatMoney(r.baseAmount)}</dd>
            </div>
            <div>
              <dt className="text-[13px] text-slate-600">Exchange gain / (loss)</dt>
              <dd className="mt-0.5">
                <Amount value={money(r.baseAmount).minus(r.sourceBaseAmount).toFixed(4)} />{" "}
                <span className="text-xs text-neutral-500">against the rate the credit was booked at</span>
              </dd>
            </div>
          </dl>
        )}
        {r.notes && <p className="whitespace-pre-line border-t border-neutral-200 px-4 py-3 text-sm text-neutral-600">{r.notes}</p>}
      </Card>

      {r.status === "posted" && canWrite && (
        <Card className="mt-6 p-4">
          <h2 className="text-sm font-semibold">Void this refund</h2>
          <p className="mt-1 text-sm text-neutral-500">
            Refunds cannot be edited or deleted. Voiding posts a reversing entry and the credit is available again.
          </p>
          <VoidForm
            action={voidSupplierRefundAction.bind(null, r.id)}
            defaultDate={today < r.refundDate ? r.refundDate : today}
            buttonLabel="Void refund"
            confirm="Void this refund? A reversing entry is posted and the credit becomes available again."
          />
        </Card>
      )}
    </>
  );
}
