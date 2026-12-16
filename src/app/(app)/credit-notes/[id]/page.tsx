import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { emailDefaults, emailsForDocument, getCreditNote } from "@/lib/invoicing";
import { mailConfigured } from "@/lib/mail";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso, formatDateTime } from "@/lib/dates";
import { formatRate } from "@/lib/currency/convert";
import { formatMoney, inCurrency, money } from "@/lib/money";
import { deleteCreditNoteDraftAction, issueCreditNoteAction, voidCreditNoteAction } from "@/app/actions/credits";
import { ActionButton } from "@/components/action-form";
import { Attachments } from "@/components/attachments";
import { EmailForm } from "@/components/email-form";
import { EmailHistory } from "@/components/email-history";
import { VoidForm } from "@/components/void-form";
import { Amount, Badge, btn, Card, CreditNoteStatusBadge, PageHeader, td, tdRight, th, thRight, TableScroll, rowClickable, rowLink } from "@/components/ui";

function plain(stored: string, minDecimals = 0) {
  const d = money(stored);
  return d.toFixed(Math.max(minDecimals, d.decimalPlaces()));
}

export const metadata = { title: "Credit note" };

export default async function CreditNotePage({ params }: PageProps<"/credit-notes/[id]">) {
  const { db, companyId, company, canWrite } = await ledgerContext();
  const id = parseId((await params).id);
  const cn = await orNotFound(getCreditNote(db, companyId, id));
  const today = todayIso();
  const issued = cn.status === "issued";
  const [emails, defaults] = issued
    ? await Promise.all([emailsForDocument(db, companyId, { type: "credit_note", id }), emailDefaults(db, companyId, { type: "credit_note", id })])
    : [[], null];
  const hasUnused = issued && money(cn.unused).gt(0);
  const postedRefunds = cn.refunds.filter((r) => r.status === "posted");
  const showTax = cn.lines.some((l) => l.taxCode !== null || !money(l.taxRate).isZero());
  const source = `credit-note:${cn.id}`;

  return (
    <>
      <PageHeader
        back={{ href: "/credit-notes", label: "Credit notes" }}
        title={
          <span className="flex items-center gap-3">
            {cn.status === "draft" ? "Draft credit note" : `Credit note ${cn.label}`}
            <CreditNoteStatusBadge status={cn.status} unused={cn.unused} />
            {cn.isOpening && <Badge tone="info">Opening balance</Badge>}
          </span>
        }
        subtitle={`${cn.customer.name} · ${cn.currency ?? company.baseCurrency} ${formatMoney(cn.total)}`}
        actions={
          <>
            {cn.status !== "draft" && (
              <a href={`/credit-notes/${cn.id}/pdf`} target="_blank" rel="noopener" className={btn.secondary}>
                Download PDF
              </a>
            )}
            {hasUnused && canWrite && (
              <>
                <Link href={`/refunds/new?source=${source}`} className={btn.secondary}>
                  Refund
                </Link>
                <Link href={`/customers/${cn.customer.id}/apply-credit?source=${source}`} className={btn.primary}>
                  Apply credit
                </Link>
              </>
            )}
            {cn.status === "draft" && canWrite && (
              <>
                <ActionButton
                  action={deleteCreditNoteDraftAction.bind(null, cn.id)}
                  variant="danger"
                  confirm="Delete this draft credit note? This cannot be undone."
                >
                  Delete draft
                </ActionButton>
                <Link href={`/credit-notes/${cn.id}/edit`} className={btn.secondary}>
                  Edit
                </Link>
                <ActionButton
                  action={issueCreditNoteAction.bind(null, cn.id)}
                  variant="primary"
                  pendingLabel="Issuing…"
                  confirm="Issue this credit note? It gets a number, is posted to the ledger and can no longer be edited."
                >
                  Issue credit note
                </ActionButton>
              </>
            )}
          </>
        }
      />

      {cn.status === "draft" && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          This is a draft. It has no number and nothing is in the ledger yet. Issue it to post it
          {cn.invoice ? ` and settle ${cn.invoice.label}` : ""}.
        </div>
      )}
      {cn.journalEntry && (
        <div className="mb-4 rounded-md border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-700">
          Posted to the ledger as{" "}
          <Link href={`/journal/${cn.journalEntry.id}`} className="font-medium underline">
            entry #{cn.journalEntry.entryNumber}
          </Link>
          {cn.issuedAt && (
            <>
              {" "}on {formatDateTime(cn.issuedAt)}
              {cn.issuedBy && ` by ${cn.issuedBy}`}
            </>
          )}
          .
          {cn.voidEntry && (
            <>
              {" "}Voided by{" "}
              <Link href={`/journal/${cn.voidEntry.id}`} className="font-medium underline">
                entry #{cn.voidEntry.entryNumber}
              </Link>
              {cn.voidedAt && ` on ${formatDateTime(cn.voidedAt)}`}
              {cn.voidedBy && ` by ${cn.voidedBy}`}.
            </>
          )}
        </div>
      )}
      {(cn.returnedValue || (cn.location && cn.lines.some((l) => l.returnToStock))) && (
        <div className="mb-4 flex flex-wrap gap-x-8 gap-y-1 rounded-md border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-700">
          {cn.location && (
            <span>
              <span className="text-neutral-500">Returned to</span> {cn.location.name}
            </span>
          )}
          {cn.returnedValue && (
            <span>
              <span className="text-neutral-500">Stock returned at cost</span>{" "}
              <span className="tabular-nums">
                {cn.currency ? `${company.baseCurrency} ` : ""}
                {formatMoney(cn.returnedValue)}
              </span>
            </span>
          )}
        </div>
      )}

      <Card className="relative overflow-hidden p-5 sm:p-8">
        {cn.status === "void" && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="-rotate-12 rounded-lg border-8 border-red-300/70 px-8 py-2 text-7xl font-bold tracking-widest text-red-300/70">
              VOID
            </span>
          </div>
        )}
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="text-xl font-semibold text-neutral-900">{company.name}</div>
          <div className="text-right">
            <div className="text-2xl font-semibold tracking-tight text-neutral-900">
              {cn.status === "draft" ? "DRAFT CREDIT NOTE" : "CREDIT NOTE"}
            </div>
            {cn.creditNoteNumber && <div className="mt-1 text-sm font-medium text-neutral-700">{cn.label}</div>}
          </div>
        </div>
        <div className="mt-8 grid grid-cols-1 gap-6 sm:grid-cols-2">
          <div>
            <div className="text-[13px] font-medium text-slate-600">Customer</div>
            <div className="mt-1 font-medium text-slate-900">
              <Link href={`/customers/${cn.customer.id}`} className="hover:underline">
                {cn.customer.name}
              </Link>
            </div>
            {cn.customer.address && <div className="whitespace-pre-line text-sm text-neutral-700">{cn.customer.address}</div>}
            {cn.customer.email && <div className="text-sm text-neutral-700">{cn.customer.email}</div>}
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 self-start text-sm sm:justify-self-end">
            <dt className="text-neutral-500">Date</dt>
            <dd className="text-right font-medium">{formatDate(cn.issueDate)}</dd>
            {cn.invoice && (
              <>
                <dt className="text-neutral-500">Credits invoice</dt>
                <dd className="text-right font-medium">
                  <Link href={`/invoices/${cn.invoice.id}`} className="underline">
                    {cn.invoice.label}
                  </Link>
                </dd>
              </>
            )}
            {cn.reference && (
              <>
                <dt className="text-neutral-500">Reference</dt>
                <dd className="text-right font-medium">{cn.reference}</dd>
              </>
            )}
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
              {cn.lines.map((l) => (
                <tr key={l.id} className="align-top">
                  <td className="py-2.5 pr-1.5 sm:pr-3 text-slate-900">
                    {l.description}
                    <div className="text-xs text-slate-400">
                      {l.accountCode} · {l.accountName}
                      {l.returnToStock && <span className="ml-2 font-medium text-emerald-700">Returned to stock</span>}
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
                    <Amount currency={cn.currency} value={l.amount} />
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
              <dd className="tabular-nums">{formatMoney(cn.subtotal)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-neutral-500">Tax</dt>
              <dd className="tabular-nums">{formatMoney(cn.taxTotal)}</dd>
            </div>
            <div className="flex justify-between border-t-2 border-neutral-200 pt-2 text-base font-semibold">
              <dt>Total credit</dt>
              <dd className="tabular-nums">
                {cn.currency ?? company.baseCurrency} {formatMoney(cn.total)}
              </dd>
            </div>
            {cn.currency && (
              <div className="flex justify-between text-xs text-neutral-500 print:hidden">
                {cn.status === "draft" ? (
                  <>
                    <dt>Exchange rate</dt>
                    <dd className="tabular-nums">
                      {cn.exchangeRate ? formatRate(cn.exchangeRate) : "rate table's, when issued"}
                    </dd>
                  </>
                ) : (
                  <>
                    <dt>
                      In {company.baseCurrency} at {cn.exchangeRate ? formatRate(cn.exchangeRate) : "–"}
                    </dt>
                    <dd className="tabular-nums">{formatMoney(cn.baseTotal)}</dd>
                  </>
                )}
              </div>
            )}
          </dl>
        </div>
        {cn.notes && (
          <div className="mt-8 border-t border-slate-200 pt-4">
            <div className="text-[13px] font-medium text-slate-600">Notes</div>
            <p className="mt-1 whitespace-pre-line text-sm text-slate-700">{cn.notes}</p>
          </div>
        )}
      </Card>

      <Attachments
        db={db}
        companyId={companyId}
        on={{ type: "credit_note", id: cn.id }}
        canWrite={canWrite}
        lockedAs={cn.status === "draft" ? null : `${cn.status} credit note`}
        className="mt-6"
      />

      {cn.status !== "draft" && (
        <Card className="mt-6 overflow-x-auto">
          <h2 className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">How the credit was used</h2>
          <table className="w-full">
            <thead className="border-b border-slate-200">
              <tr>
                <th className={th}>Used for</th>
                <th className={th}>Date</th>
                <th className={thRight}>Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {cn.allocations.map((a, i) => (
                <tr key={`a${i}`} className={rowClickable}>
                  <td className={td}>
                    Applied to{" "}
                    <Link href={`/invoices/${a.invoiceId}`} className={`font-medium hover:underline ${rowLink}`}>
                      {a.label}
                    </Link>
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(a.appliedDate)}</td>
                  <td className={tdRight}>
                    <Amount currency={cn.currency} value={a.amount} />
                  </td>
                </tr>
              ))}
              {cn.refunds.map((r) => (
                <tr key={`r${r.id}`} className={rowClickable}>
                  <td className={td}>
                    Refunded as{" "}
                    <Link href={`/refunds/${r.id}`} className={`font-medium hover:underline ${rowLink}`}>
                      {r.label}
                    </Link>
                    {r.status === "void" && (
                      <span className="ml-2">
                        <Badge>Void</Badge>
                      </span>
                    )}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(r.refundDate)}</td>
                  <td className={tdRight}>
                    <Amount currency={cn.currency} value={r.amount} className={r.status === "void" ? "text-neutral-400 line-through" : ""} />
                  </td>
                </tr>
              ))}
              {cn.allocations.length === 0 && cn.refunds.length === 0 && (
                <tr>
                  <td colSpan={3} className={`${td} text-neutral-500`}>
                    {issued ? "Not used yet." : "Nothing: the credit note is void."}
                  </td>
                </tr>
              )}
            </tbody>
            {issued && (
              <tfoot className="border-t border-neutral-200">
                <tr>
                  <td colSpan={2} className={`${tdRight} font-semibold`}>
                    Unused credit
                  </td>
                  <td className={`${tdRight} font-semibold`}>
                    <Amount currency={cn.currency} value={cn.unused} />
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </Card>
      )}

      {issued && defaults && canWrite && (
        <Card className="mt-6 p-4">
          <h2 className="mb-3 text-sm font-semibold">Send to the customer</h2>
          <EmailForm document={{ type: "credit_note", id: cn.id }} defaults={defaults} configured={mailConfigured()} />
        </Card>
      )}
      <EmailHistory emails={emails} />

      {issued && canWrite && (
        <Card className="mt-6 p-4">
          <h2 className="text-sm font-semibold">Cancel this credit note</h2>
          {postedRefunds.length > 0 ? (
            <p className="mt-1 text-sm text-neutral-500">
              {inCurrency(cn.refunded, cn.currency)} of this credit was refunded. To cancel the credit note, void its refunds first.
            </p>
          ) : (
            <>
              <p className="mt-1 text-sm text-neutral-500">
                Voiding posts a reversing entry and the invoices it settled are owed again.
                {cn.returnedValue && " Returned goods go back out of stock, which needs them untouched since the return."}
              </p>
              <VoidForm
                action={voidCreditNoteAction.bind(null, cn.id)}
                defaultDate={today < cn.issueDate ? cn.issueDate : today}
                buttonLabel="Void credit note"
                confirm="Void this credit note? A reversing entry is posted and the credit note is kept as void."
              />
            </>
          )}
        </Card>
      )}
    </>
  );
}
