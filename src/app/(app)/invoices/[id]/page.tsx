import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import {
  creditsForInvoice,
  customerCreditTotal,
  emailDefaults,
  emailsForDocument,
  getInvoice,
  listCreditNotes,
  PAYMENT_METHOD_LABELS,
  paymentsForInvoice,
} from "@/lib/invoicing";
import { mailConfigured } from "@/lib/mail";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso, formatDateTime } from "@/lib/dates";
import { formatRate, toBase } from "@/lib/currency/convert";
import { formatMoney, inCurrency, money } from "@/lib/money";
import { deleteInvoiceDraftAction, issueInvoiceAction } from "@/app/actions/invoicing";
import { ActionButton } from "@/components/action-form";
import { Attachments } from "@/components/attachments";
import { EmailForm } from "@/components/email-form";
import { EmailHistory } from "@/components/email-history";
import { Amount, Badge, btn, Card, CreditNoteStatusBadge, InvoiceStatusBadge, PageHeader, td, tdRight, th, thRight, TableScroll, rowClickable, rowLink } from "@/components/ui";
import { PrintButton, VoidForm } from "./invoice-actions";

function plain(stored: string, minDecimals = 0) {
  const d = money(stored);
  return d.toFixed(Math.max(minDecimals, d.decimalPlaces()));
}

export const metadata = { title: "Invoice" };

export default async function InvoicePage({ params }: PageProps<"/invoices/[id]">) {
  const { db, companyId, company, canWrite } = await ledgerContext();
  const id = parseId((await params).id);
  const inv = await orNotFound(getInvoice(db, companyId, id));
  const today = todayIso();
  const issued = inv.status === "issued";
  const [payments, credits, creditNotes, creditAvailable, emails, defaults] = await Promise.all([
    paymentsForInvoice(db, companyId, id),
    creditsForInvoice(db, companyId, id),
    listCreditNotes(db, companyId, { invoiceId: id }),
    issued ? customerCreditTotal(db, companyId, inv.customer.id) : Promise.resolve("0"),
    issued ? emailsForDocument(db, companyId, { type: "invoice", id }) : Promise.resolve([]),
    issued ? emailDefaults(db, companyId, { type: "invoice", id }) : Promise.resolve(null),
  ]);
  const settledBy = [
    ...payments.map((p) => ({
      key: `p${p.id}-${p.appliedDate}`,
      href: `/payments/${p.id}`,
      label: `Payment ${p.label}`,
      detail: PAYMENT_METHOD_LABELS[p.method],
      date: p.appliedDate,
      amount: p.amount,
      void: p.status === "void",
    })),
    ...credits.map((c) => ({
      key: `c${c.id}-${c.appliedDate}`,
      href: `/credit-notes/${c.id}`,
      label: `Credit note ${c.label}`,
      detail: "Credit",
      date: c.appliedDate,
      amount: c.amount,
      void: c.status === "void",
    })),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const issuedCredits = creditNotes.filter((c) => c.status === "issued");
  const owing = money(inv.balanceDue).gt(0);
  const hasPaid = money(inv.amountPaid).gt(0);
  const overdue = inv.status === "issued" && owing && inv.dueDate < today;
  const showTax = inv.lines.some((l) => l.taxCode !== null || !money(l.taxRate).isZero());
  // The invoice is in its customer's currency; the books (and the cost of goods) are in the base currency.
  const code = inv.currency ?? company.baseCurrency;
  const subtotalBase = inv.currency && inv.exchangeRate ? toBase(inv.subtotal, inv.exchangeRate) : money(inv.subtotal);

  return (
    <>
      <div className="print:hidden">
        <PageHeader
          back={{ href: "/invoices", label: "Invoices" }}
          title={
            <span className="flex items-center gap-3">
              {inv.status === "draft" ? "Draft invoice" : `Invoice ${inv.label}`}
              <InvoiceStatusBadge status={inv.status} overdue={overdue} total={inv.total} balance={inv.balanceDue} />
              {inv.isOpening && <Badge tone="info">Opening balance</Badge>}
            </span>
          }
          subtitle={`${inv.customer.name} · ${code} ${formatMoney(inv.total)}`}
          actions={
            <>
              <PrintButton />
              {inv.status !== "draft" && (
                <a href={`/invoices/${inv.id}/pdf`} target="_blank" rel="noopener" className={btn.secondary}>
                  Download PDF
                </a>
              )}
              {issued && canWrite && (
                <Link href={`/credit-notes/new?invoice=${inv.id}`} className={btn.secondary}>
                  Credit note
                </Link>
              )}
              {issued && owing && money(creditAvailable).gt(0) && canWrite && (
                <Link href={`/customers/${inv.customer.id}/apply-credit`} className={btn.secondary}>
                  Apply credit ({inCurrency(creditAvailable, inv.currency)})
                </Link>
              )}
              {inv.status === "issued" && owing && canWrite && (
                <Link href={`/payments/new?customer=${inv.customer.id}&invoice=${inv.id}`} className={btn.primary}>
                  Record payment
                </Link>
              )}
              {inv.status === "draft" && canWrite && (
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
            {inv.recurringInvoiceId && (
              <>
                {" "}It was created by a{" "}
                <Link href={`/invoices/recurring/${inv.recurringInvoiceId}`} className="font-medium underline">
                  recurring schedule
                </Link>
                .
              </>
            )}
          </div>
        )}
        {inv.journalEntry && (
          <div className="mb-4 rounded-md border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-700">
            Posted to the ledger as{" "}
            <Link href={`/journal/${inv.journalEntry.id}`} className="font-medium underline">
              entry #{inv.journalEntry.entryNumber}
            </Link>
            {inv.issuedAt && (
              <>
                {" "}on {formatDateTime(inv.issuedAt)}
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
                {inv.voidedAt && ` on ${formatDateTime(inv.voidedAt)}`}.
              </>
            )}
          </div>
        )}
        {(inv.location || inv.costOfGoods) && (
          <div className="mb-4 flex flex-wrap gap-x-8 gap-y-1 rounded-md border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-700">
            {inv.location && (
              <span>
                <span className="text-neutral-500">Ships from</span> {inv.location.name}
              </span>
            )}
            {inv.costOfGoods && (
              <>
                <span>
                  <span className="text-neutral-500">Cost of goods sold</span>{" "}
                  <span className="tabular-nums">{formatMoney(inv.costOfGoods)}</span>
                </span>
                <span>
                  <span className="text-neutral-500">Gross margin</span>{" "}
                  <span className="tabular-nums">
                    {formatMoney(subtotalBase.minus(inv.costOfGoods))}
                    {subtotalBase.gt(0) &&
                      ` (${subtotalBase.minus(inv.costOfGoods).div(subtotalBase).times(100).toFixed(1)}%)`}
                    {inv.currency && ` in ${company.baseCurrency}`}
                  </span>
                </span>
              </>
            )}
          </div>
        )}
      </div>

      {/* The invoice document: this is what prints. */}
      <Card className="relative overflow-hidden p-5 sm:p-8 print:border-0 print:p-0 print:shadow-none">
        {inv.status === "void" && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="-rotate-12 rounded-lg border-8 border-red-300/70 px-8 py-2 text-7xl font-bold tracking-widest text-red-300/70">
              VOID
            </span>
          </div>
        )}
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div>
            <div className="text-xl font-semibold text-neutral-900">{company.name}</div>
          </div>
          <div className="text-right">
            <div className="text-2xl font-semibold tracking-tight text-neutral-900">
              {inv.status === "draft" ? "DRAFT INVOICE" : "INVOICE"}
            </div>
            {inv.invoiceNumber && <div className="mt-1 text-sm font-medium text-neutral-700">{inv.label}</div>}
          </div>
        </div>

        <div className="mt-8 grid grid-cols-1 gap-6 sm:grid-cols-2">
          <div>
            <div className="text-[13px] font-medium text-slate-600">Bill to</div>
            <div className="mt-1 font-medium text-slate-900">{inv.customer.name}</div>
            {inv.customer.address && (
              <div className="whitespace-pre-line text-sm text-neutral-700">{inv.customer.address}</div>
            )}
            {inv.customer.email && <div className="text-sm text-neutral-700">{inv.customer.email}</div>}
            {inv.customer.phone && <div className="text-sm text-neutral-700">{inv.customer.phone}</div>}
            {inv.customer.taxId && <div className="text-sm text-neutral-500">Tax ID: {inv.customer.taxId}</div>}
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 self-start text-sm sm:justify-self-end">
            <dt className="text-neutral-500">Issue date</dt>
            <dd className="text-right font-medium">{formatDate(inv.issueDate)}</dd>
            <dt className="text-neutral-500">Due date</dt>
            <dd className={`text-right font-medium ${overdue ? "text-red-700" : ""}`}>{formatDate(inv.dueDate)}</dd>
            {inv.reference && (
              <>
                <dt className="text-neutral-500">Reference</dt>
                <dd className="text-right font-medium">{inv.reference}</dd>
              </>
            )}
            <dt className="text-neutral-500">Currency</dt>
            <dd className="text-right font-medium">{code}</dd>
          </dl>
        </div>

        <TableScroll className="mt-8">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b-2 border-slate-200 text-left text-[13px] font-medium text-slate-600">
                <th className="py-2 pr-1.5 sm:pr-3">Description</th>
                <th className="px-1.5 sm:px-3 py-2 text-right">Qty</th>
                <th className="px-1.5 sm:px-3 py-2 text-right">Unit price</th>
                {showTax && <th className="px-1.5 sm:px-3 py-2 text-right">Tax</th>}
                <th className="py-2 pl-1.5 sm:pl-3 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {inv.lines.map((l) => (
                <tr key={l.id} className="align-top">
                  <td className="py-2.5 pr-1.5 sm:pr-3 text-slate-900">
                    {l.description}
                    <div className="text-xs text-slate-400 print:hidden">
                      {l.accountCode} · {l.accountName}
                    </div>
                  </td>
                  <td className="px-1.5 sm:px-3 py-2.5 text-right tabular-nums">{plain(l.quantity)}</td>
                  <td className="px-1.5 sm:px-3 py-2.5 text-right tabular-nums">{formatMoney(plain(l.unitPrice, 2))}</td>
                  {showTax && (
                    <td className="px-1.5 sm:px-3 py-2.5 text-right tabular-nums text-slate-500">
                      {l.taxCode ? `${l.taxCode} · ${plain(l.taxRate)}%` : money(l.taxRate).isZero() ? "—" : `${plain(l.taxRate)}%`}
                    </td>
                  )}
                  <td className="py-2.5 pl-1.5 sm:pl-3 text-right tabular-nums">
                    <Amount value={l.amount} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>

        <div className="mt-4 flex justify-end">
          <dl className="w-full max-w-64 space-y-1 text-sm">
            <div className="flex justify-between">
              <dt className="text-neutral-500">Subtotal</dt>
              <dd className="tabular-nums">{formatMoney(inv.subtotal)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-neutral-500">Tax</dt>
              <dd className="tabular-nums">{formatMoney(inv.taxTotal)}</dd>
            </div>
            <div className="flex justify-between border-t-2 border-neutral-200 pt-2 text-base font-semibold">
              <dt>{hasPaid ? "Total" : "Total due"}</dt>
              <dd className="tabular-nums">
                {code} {formatMoney(inv.total)}
              </dd>
            </div>
            {inv.currency && (
              <div className="flex justify-between text-xs text-neutral-500 print:hidden">
                {inv.status === "draft" ? (
                  <>
                    <dt>Exchange rate</dt>
                    <dd className="tabular-nums">
                      {inv.exchangeRate ? formatRate(inv.exchangeRate) : "rate table's, when issued"}
                    </dd>
                  </>
                ) : (
                  <>
                    <dt>
                      In {company.baseCurrency} at {inv.exchangeRate ? formatRate(inv.exchangeRate) : "–"}
                    </dt>
                    <dd className="tabular-nums">{formatMoney(inv.baseTotal)}</dd>
                  </>
                )}
              </div>
            )}
            {hasPaid && (
              <>
                <div className="flex justify-between">
                  <dt className="text-neutral-500">{credits.length ? "Paid and credited" : "Paid"}</dt>
                  <dd className="tabular-nums">−{formatMoney(inv.amountPaid)}</dd>
                </div>
                <div className="flex justify-between border-t border-neutral-200 pt-2 text-base font-semibold">
                  <dt>Balance due</dt>
                  <dd className="tabular-nums">
                    {code} {formatMoney(inv.balanceDue)}
                  </dd>
                </div>
              </>
            )}
          </dl>
        </div>

        {inv.notes && (
          <div className="mt-8 border-t border-slate-200 pt-4">
            <div className="text-[13px] font-medium text-slate-600">Notes</div>
            <p className="mt-1 whitespace-pre-line text-sm text-slate-700">{inv.notes}</p>
          </div>
        )}
      </Card>

      <Attachments
        db={db}
        companyId={companyId}
        on={{ type: "invoice", id: inv.id }}
        canWrite={canWrite}
        lockedAs={inv.status === "draft" ? null : `${inv.status} invoice`}
        className="mt-6"
      />

      {settledBy.length > 0 && (
        <Card className="mt-6 print:hidden">
          <h2 className="border-b border-slate-200 px-4 py-3 text-sm font-semibold">Payments and credits</h2>
          <TableScroll>
            <table className="w-full">
              <thead className="border-b border-slate-200">
                <tr>
                  <th className={th}>From</th>
                  <th className={th}>Applied</th>
                  <th className={th}>Method</th>
                  <th className={thRight}>Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {settledBy.map((p) => (
                  <tr key={p.key} className={rowClickable}>
                    <td className={td}>
                      <Link href={p.href} className={`font-medium hover:underline ${rowLink}`}>
                        {p.label}
                      </Link>
                      {p.void && (
                        <span className="ml-2">
                          <Badge>Void</Badge>
                        </span>
                      )}
                    </td>
                    <td className={`${td} whitespace-nowrap`}>{formatDate(p.date)}</td>
                    <td className={`${td} text-slate-500`}>{p.detail}</td>
                    <td className={tdRight}>
                      <Amount value={p.amount} className={p.void ? "text-slate-400 line-through" : ""} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </Card>
      )}

      {creditNotes.length > 0 && (
        <Card className="mt-6 print:hidden">
          <h2 className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">Credit notes for this invoice</h2>
          <ul className="divide-y divide-neutral-100">
            {creditNotes.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <span className="flex items-center gap-2">
                  <Link href={`/credit-notes/${c.id}`} className="font-medium hover:underline">
                    {c.status === "draft" ? "Draft credit note" : c.label}
                  </Link>
                  <CreditNoteStatusBadge status={c.status} unused={c.unused} />
                  <span className="text-neutral-500">{formatDate(c.issueDate)}</span>
                </span>
                <Amount value={c.total} className={c.status === "void" ? "text-neutral-400 line-through" : ""} />
              </li>
            ))}
          </ul>
        </Card>
      )}

      {issued && defaults && canWrite && (
        <Card className="mt-6 p-4 print:hidden">
          <h2 className="mb-3 text-sm font-semibold">Send to the customer</h2>
          <EmailForm document={{ type: "invoice", id: inv.id }} defaults={defaults} configured={mailConfigured()} />
        </Card>
      )}
      <div className="print:hidden">
        <EmailHistory emails={emails} />
      </div>

      {inv.status === "issued" && canWrite && (
        <Card className="mt-6 p-4 print:hidden">
          <h2 className="text-sm font-semibold">Cancel this invoice</h2>
          {issuedCredits.length > 0 ? (
            <p className="mt-1 text-sm text-neutral-500">
              This invoice has credit notes ({issuedCredits.map((c) => c.label).join(", ")}). To cancel the rest of it,
              issue another credit note; to cancel it entirely, void the credit notes first.
            </p>
          ) : hasPaid ? (
            <p className="mt-1 text-sm text-neutral-500">
              {inCurrency(inv.amountPaid, inv.currency)} has been paid on this invoice. To cancel it, void its payments first, or
              issue a credit note for what is still owed.
            </p>
          ) : (
            <>
              <p className="mt-1 text-sm text-neutral-500">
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
