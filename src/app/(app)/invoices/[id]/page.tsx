import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { getInvoice, PAYMENT_METHOD_LABELS, paymentsForInvoice } from "@/lib/invoicing";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso } from "@/lib/dates";
import { formatMoney, money } from "@/lib/money";
import { deleteInvoiceDraftAction, issueInvoiceAction } from "@/app/actions/invoicing";
import { ActionButton } from "@/components/action-form";
import { Amount, Badge, btn, Card, InvoiceStatusBadge, PageHeader, td, tdRight, th, thRight } from "@/components/ui";
import { PrintButton, VoidForm } from "./invoice-actions";

function plain(stored: string, minDecimals = 0) {
  const d = money(stored);
  return d.toFixed(Math.max(minDecimals, d.decimalPlaces()));
}

export const metadata = { title: "Invoice" };

export default async function InvoicePage({ params }: PageProps<"/invoices/[id]">) {
  const { db, companyId, company } = await ledgerContext();
  const id = parseId((await params).id);
  const inv = await orNotFound(getInvoice(db, companyId, id));
  const today = todayIso();
  const payments = await paymentsForInvoice(db, companyId, id);
  const owing = money(inv.balanceDue).gt(0);
  const hasPaid = money(inv.amountPaid).gt(0);
  const overdue = inv.status === "issued" && owing && inv.dueDate < today;
  const showTax = inv.lines.some((l) => !money(l.taxRate).isZero());

  return (
    <>
      <div className="print:hidden">
        <PageHeader
          back={{ href: "/invoices", label: "Invoices" }}
          title={
            <span className="flex items-center gap-3">
              {inv.status === "draft" ? "Draft invoice" : `Invoice ${inv.label}`}
              <InvoiceStatusBadge status={inv.status} overdue={overdue} total={inv.total} balance={inv.balanceDue} />
            </span>
          }
          subtitle={`${inv.customer.name} · ${company.baseCurrency} ${formatMoney(inv.total)}`}
          actions={
            <>
              <PrintButton />
              {inv.status === "issued" && owing && (
                <Link href={`/payments/new?customer=${inv.customer.id}&invoice=${inv.id}`} className={btn.primary}>
                  Record payment
                </Link>
              )}
              {inv.status === "draft" && (
                <>
                  <ActionButton
                    action={deleteInvoiceDraftAction.bind(null, inv.id)}
                    variant="danger"
                    confirm="Delete this draft invoice? This cannot be undone."
                  >
                    Delete draft
                  </ActionButton>
                  <Link href={`/invoices/${inv.id}/edit`} className={btn.secondary}>
                    Edit
                  </Link>
                  <ActionButton
                    action={issueInvoiceAction.bind(null, inv.id)}
                    variant="primary"
                    pendingLabel="Issuing…"
                    confirm="Issue this invoice? It gets a number, is posted to the ledger and can no longer be edited."
                  >
                    Issue invoice
                  </ActionButton>
                </>
              )}
            </>
          }
        />

        {inv.status === "draft" && (
          <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            This is a draft. It has no number and nothing is in the ledger yet. Issue it to post it.
          </div>
        )}
        {inv.journalEntry && (
          <div className="mb-4 rounded-md border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
            Posted to the ledger as{" "}
            <Link href={`/journal/${inv.journalEntry.id}`} className="font-medium underline">
              entry #{inv.journalEntry.entryNumber}
            </Link>
            {inv.issuedAt && (
              <>
                {" "}on {inv.issuedAt.toLocaleString("en-US")}
                {inv.issuedBy && ` by ${inv.issuedBy}`}
              </>
            )}
            .
            {inv.voidEntry && (
              <>
                {" "}Voided by{" "}
                <Link href={`/journal/${inv.voidEntry.id}`} className="font-medium underline">
                  entry #{inv.voidEntry.entryNumber}
                </Link>
                {inv.voidedAt && ` on ${inv.voidedAt.toLocaleString("en-US")}`}.
              </>
            )}
          </div>
        )}
        {(inv.location || inv.costOfGoods) && (
          <div className="mb-4 flex flex-wrap gap-x-8 gap-y-1 rounded-md border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
            {inv.location && (
              <span>
                <span className="text-slate-500">Ships from</span> {inv.location.name}
              </span>
            )}
            {inv.costOfGoods && (
              <>
                <span>
                  <span className="text-slate-500">Cost of goods sold</span>{" "}
                  <span className="tabular-nums">{formatMoney(inv.costOfGoods)}</span>
                </span>
                <span>
                  <span className="text-slate-500">Gross margin</span>{" "}
                  <span className="tabular-nums">
                    {formatMoney(money(inv.subtotal).minus(inv.costOfGoods))}
                    {money(inv.subtotal).gt(0) &&
                      ` (${money(inv.subtotal).minus(inv.costOfGoods).div(inv.subtotal).times(100).toFixed(1)}%)`}
                  </span>
                </span>
              </>
            )}
          </div>
        )}
      </div>

      {/* The invoice document: this is what prints. */}
      <Card className="relative overflow-hidden p-8 print:border-0 print:p-0 print:shadow-none">
        {inv.status === "void" && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="-rotate-12 rounded-lg border-8 border-red-300/70 px-8 py-2 text-7xl font-bold tracking-widest text-red-300/70">
              VOID
            </span>
          </div>
        )}
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div>
            <div className="text-xl font-semibold text-slate-900">{company.name}</div>
          </div>
          <div className="text-right">
            <div className="text-2xl font-semibold tracking-tight text-slate-900">
              {inv.status === "draft" ? "DRAFT INVOICE" : "INVOICE"}
            </div>
            {inv.invoiceNumber && <div className="mt-1 text-sm font-medium text-slate-700">{inv.label}</div>}
          </div>
        </div>

        <div className="mt-8 grid gap-6 sm:grid-cols-2">
          <div>
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Bill to</div>
            <div className="mt-1 font-medium text-slate-900">{inv.customer.name}</div>
            {inv.customer.address && (
              <div className="whitespace-pre-line text-sm text-slate-700">{inv.customer.address}</div>
            )}
            {inv.customer.email && <div className="text-sm text-slate-700">{inv.customer.email}</div>}
            {inv.customer.phone && <div className="text-sm text-slate-700">{inv.customer.phone}</div>}
            {inv.customer.taxId && <div className="text-sm text-slate-500">Tax ID: {inv.customer.taxId}</div>}
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 self-start text-sm sm:justify-self-end">
            <dt className="text-slate-500">Issue date</dt>
            <dd className="text-right font-medium">{formatDate(inv.issueDate)}</dd>
            <dt className="text-slate-500">Due date</dt>
            <dd className={`text-right font-medium ${overdue ? "text-red-700" : ""}`}>{formatDate(inv.dueDate)}</dd>
            {inv.reference && (
              <>
                <dt className="text-slate-500">Reference</dt>
                <dd className="text-right font-medium">{inv.reference}</dd>
              </>
            )}
            <dt className="text-slate-500">Currency</dt>
            <dd className="text-right font-medium">{company.baseCurrency}</dd>
          </dl>
        </div>

        <table className="mt-8 w-full text-sm">
          <thead>
            <tr className="border-b-2 border-slate-200 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <th className="py-2 pr-3">Description</th>
              <th className="px-3 py-2 text-right">Qty</th>
              <th className="px-3 py-2 text-right">Unit price</th>
              {showTax && <th className="px-3 py-2 text-right">Tax</th>}
              <th className="py-2 pl-3 text-right">Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {inv.lines.map((l) => (
              <tr key={l.id} className="align-top">
                <td className="py-2.5 pr-3 text-slate-900">
                  {l.description}
                  <div className="text-xs text-slate-400 print:hidden">
                    {l.accountCode} · {l.accountName}
                  </div>
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">{plain(l.quantity)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">{formatMoney(plain(l.unitPrice, 2))}</td>
                {showTax && (
                  <td className="px-3 py-2.5 text-right tabular-nums text-slate-500">
                    {money(l.taxRate).isZero() ? "—" : `${plain(l.taxRate)}%`}
                  </td>
                )}
                <td className="py-2.5 pl-3 text-right tabular-nums">
                  <Amount value={l.amount} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="mt-4 flex justify-end">
          <dl className="w-64 space-y-1 text-sm">
            <div className="flex justify-between">
              <dt className="text-slate-500">Subtotal</dt>
              <dd className="tabular-nums">{formatMoney(inv.subtotal)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Tax</dt>
              <dd className="tabular-nums">{formatMoney(inv.taxTotal)}</dd>
            </div>
            <div className="flex justify-between border-t-2 border-slate-200 pt-2 text-base font-semibold">
              <dt>{hasPaid ? "Total" : "Total due"}</dt>
              <dd className="tabular-nums">
                {company.baseCurrency} {formatMoney(inv.total)}
              </dd>
            </div>
            {hasPaid && (
              <>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Paid</dt>
                  <dd className="tabular-nums">−{formatMoney(inv.amountPaid)}</dd>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-semibold">
                  <dt>Balance due</dt>
                  <dd className="tabular-nums">
                    {company.baseCurrency} {formatMoney(inv.balanceDue)}
                  </dd>
                </div>
              </>
            )}
          </dl>
        </div>

        {inv.notes && (
          <div className="mt-8 border-t border-slate-200 pt-4">
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Notes</div>
            <p className="mt-1 whitespace-pre-line text-sm text-slate-700">{inv.notes}</p>
          </div>
        )}
      </Card>

      {payments.length > 0 && (
        <Card className="mt-6 print:hidden">
          <h2 className="border-b border-slate-200 px-4 py-3 text-sm font-semibold">Payments</h2>
          <table className="w-full">
            <thead className="bg-slate-50">
              <tr>
                <th className={th}>Payment</th>
                <th className={th}>Date</th>
                <th className={th}>Method</th>
                <th className={thRight}>Applied</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {payments.map((p) => (
                <tr key={p.id}>
                  <td className={td}>
                    <Link href={`/payments/${p.id}`} className="font-medium hover:underline">
                      {p.label}
                    </Link>
                    {p.status === "void" && (
                      <span className="ml-2">
                        <Badge>Void</Badge>
                      </span>
                    )}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(p.paymentDate)}</td>
                  <td className={`${td} text-slate-500`}>{PAYMENT_METHOD_LABELS[p.method]}</td>
                  <td className={tdRight}>
                    <Amount value={p.amount} className={p.status === "void" ? "text-slate-400 line-through" : ""} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {inv.status === "issued" && (
        <Card className="mt-6 p-4 print:hidden">
          <h2 className="text-sm font-semibold">Cancel this invoice</h2>
          {hasPaid ? (
            <p className="mt-1 text-sm text-slate-500">
              {formatMoney(inv.amountPaid)} has been paid on this invoice. To cancel it, void its payments first.
            </p>
          ) : (
            <>
              <p className="mt-1 text-sm text-slate-500">
                Issued invoices cannot be edited or deleted. Voiding posts a reversing entry and keeps the invoice on
                file, marked void, with its number.
              </p>
              <VoidForm invoiceId={inv.id} defaultDate={today < inv.issueDate ? inv.issueDate : today} />
            </>
          )}
        </Card>
      )}
    </>
  );
}
