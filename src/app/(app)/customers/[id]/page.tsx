import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import {
  AGING_BUCKET_LABELS,
  AGING_BUCKETS,
  agedReceivables,
  customerCredits,
  customerHasDocuments,
  getCustomer,
  listCreditNotes,
  listInvoices,
  listRefunds,
} from "@/lib/invoicing";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso } from "@/lib/dates";
import { formatMoney, money, sum } from "@/lib/money";
import { Attachments } from "@/components/attachments";
import { CustomerForm } from "@/components/customer-form";
import { Amount, Badge, btn, Card, CreditNoteStatusBadge, EmptyState, InvoiceStatusBadge, PageHeader, td, tdRight, th, thRight, TableScroll, aboveRowLink, rowClickable, rowLink, ViewOnly } from "@/components/ui";

export const metadata = { title: "Customer" };

export default async function CustomerPage({ params }: PageProps<"/customers/[id]">) {
  const { db, companyId, company, foreignCurrencies, canWrite } = await ledgerContext();
  const id = parseId((await params).id);
  const c = await orNotFound(getCustomer(db, companyId, id));
  const today = todayIso();
  // Everything on this page is in the customer's own currency.
  const code = c.currency ? `${c.currency} ` : "";
  const [hasDocuments, invoices, aging, credits, creditNotes, refunds] = await Promise.all([
    customerHasDocuments(db, companyId, id),
    listInvoices(db, companyId, { customerId: id, today }),
    agedReceivables(db, companyId, { asOf: today, customerId: id }),
    customerCredits(db, companyId, { customerId: id }),
    listCreditNotes(db, companyId, { customerId: id }),
    listRefunds(db, companyId, { customerId: id }),
  ]);
  const owed = aging.customers[0];
  const openBalance = sum(invoices.map((i) => i.balance));
  const credit = sum(credits.map((c) => money(c.unused)));

  return (
    <>
      <PageHeader
        back={{ href: "/customers", label: "Customers" }}
        title={c.name}
        subtitle={`Open balance ${code}${formatMoney(openBalance)}${credit.gt(0) ? ` · ${code}${formatMoney(credit)} unused credit` : ""}`}
        actions={
          <>
            {hasDocuments && (
              <Link href={`/customers/${c.id}/statement`} className={btn.secondary}>
                Statement
              </Link>
            )}
            {openBalance.gt(0) && canWrite && (
              <Link href={`/payments/new?customer=${c.id}`} className={btn.secondary}>
                Record payment
              </Link>
            )}
            {c.isActive && canWrite && (
              <Link href={`/invoices/new?customer=${c.id}`} className={btn.primary}>
                New invoice
              </Link>
            )}
          </>
        }
      />
      {/* What they owe and their documents lead; the contact details are a side panel on wide screens and come last on narrow ones. */}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-6">
        {owed && (
          <Card>
            <h2 className="flex items-center justify-between border-b border-neutral-200 px-4 py-3 text-sm font-semibold">
              Owed by age{c.currency ? ` (${c.currency})` : ""}
              <Link href="/reports/aged-receivables" className="text-xs font-normal text-neutral-500 hover:underline">
                Aged receivables →
              </Link>
            </h2>
            <dl className="grid divide-y divide-slate-100 sm:grid-cols-5 sm:divide-x sm:divide-y-0">
              {AGING_BUCKETS.map((b) => (
                <div key={b} className="flex items-baseline justify-between gap-3 px-4 py-2.5 sm:block sm:py-3">
                  <dt className="whitespace-nowrap text-[13px] text-slate-600">{AGING_BUCKET_LABELS[b]}</dt>
                  <dd className="text-sm font-medium sm:mt-1">
                    <Amount value={owed.buckets[b]} />
                  </dd>
                </div>
              ))}
            </dl>
            {!money(owed.credit).isZero() && (
              <p className="border-t border-neutral-100 px-4 py-2 text-xs text-neutral-500">
                Less {formatMoney(owed.credit)} of unused credit: {formatMoney(owed.total)} owed in all.
              </p>
            )}
          </Card>
        )}
        {credits.length > 0 && (
          <Card>
            <h2 className="flex items-center justify-between border-b border-neutral-200 px-4 py-3 text-sm font-semibold">
              Credit available
              {openBalance.gt(0) && canWrite && (
                <Link href={`/customers/${c.id}/apply-credit`} className={btn.secondary}>
                  Apply to invoices
                </Link>
              )}
            </h2>
            <TableScroll>
              <table className="w-full">
                <thead className="border-b border-slate-200">
                  <tr>
                    <th className={th}>From</th>
                    <th className={th}>Date</th>
                    <th className={thRight}>Unused</th>
                    <th className={thRight} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {credits.map((cr) => (
                    <tr key={cr.key} className={rowClickable}>
                      <td className={td}>
                        <Link
                          href={cr.type === "payment" ? `/payments/${cr.id}` : `/credit-notes/${cr.id}`}
                          className={`font-medium text-slate-900 hover:underline ${rowLink}`}
                        >
                          {cr.type === "payment" ? "Payment" : "Credit note"} {cr.label}
                        </Link>
                      </td>
                      <td className={`${td} whitespace-nowrap`}>{formatDate(cr.date)}</td>
                      <td className={tdRight}>
                        <Amount value={cr.unused} />
                      </td>
                      <td className={`${tdRight} whitespace-nowrap`}>
                        {canWrite && (
                          <Link href={`/refunds/new?source=${cr.key}`} className={`text-sm text-slate-600 underline hover:text-slate-900 ${aboveRowLink}`}>
                            Refund
                          </Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </Card>
        )}
        <Card>
          <h2 className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">Invoices</h2>
          {invoices.length === 0 ? (
            <EmptyState title="No invoices for this customer yet" />
          ) : (
            <TableScroll>
              <table className="w-full">
                <thead className="border-b border-slate-200">
                  <tr>
                    <th className={th}>Invoice</th>
                    <th className={th}>Date</th>
                    <th className={th}>Status</th>
                    <th className={thRight}>Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {invoices.map((i) => (
                    <tr key={i.id} className={rowClickable}>
                      <td className={`${td} whitespace-nowrap`}>
                        <Link href={`/invoices/${i.id}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                          {i.label}
                        </Link>
                      </td>
                      <td className={`${td} whitespace-nowrap`}>{formatDate(i.issueDate)}</td>
                      <td className={td}>
                        <InvoiceStatusBadge status={i.status} overdue={i.overdue} total={i.total} balance={i.balance} />
                      </td>
                      <td className={tdRight}>
                        <Amount value={i.total} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          )}
        </Card>
        {(creditNotes.length > 0 || refunds.length > 0) && (
          <Card>
            <h2 className="flex items-center justify-between border-b border-neutral-200 px-4 py-3 text-sm font-semibold">
              Credit notes and refunds
              {c.isActive && canWrite && (
                <Link href={`/credit-notes/new?customer=${c.id}`} className="text-xs font-normal text-neutral-500 hover:underline">
                  New credit note →
                </Link>
              )}
            </h2>
            <TableScroll>
              <table className="w-full">
                <tbody className="divide-y divide-slate-100">
                  {creditNotes.map((n) => (
                    <tr key={`cn${n.id}`} className={rowClickable}>
                      <td className={td}>
                        <Link href={`/credit-notes/${n.id}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                          {n.status === "draft" ? "Draft credit note" : n.label}
                        </Link>
                        {n.invoiceLabel && <span className="ml-2 text-xs text-slate-500">for {n.invoiceLabel}</span>}
                      </td>
                      <td className={`${td} whitespace-nowrap`}>{formatDate(n.issueDate)}</td>
                      <td className={td}>
                        <CreditNoteStatusBadge status={n.status} unused={n.unused} />
                      </td>
                      <td className={tdRight}>
                        <Amount value={n.total} className={n.status === "void" ? "text-slate-400 line-through" : ""} />
                      </td>
                    </tr>
                  ))}
                  {refunds.map((r) => (
                    <tr key={`rf${r.id}`} className={rowClickable}>
                      <td className={td}>
                        <Link href={`/refunds/${r.id}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                          Refund {r.label}
                        </Link>
                        <span className="ml-2 text-xs text-slate-500">of {r.sourceLabel}</span>
                      </td>
                      <td className={`${td} whitespace-nowrap`}>{formatDate(r.refundDate)}</td>
                      <td className={td}>{r.status === "void" ? <Badge>Void</Badge> : <Badge tone="ok">Paid out</Badge>}</td>
                      <td className={tdRight}>
                        <Amount value={r.amount} className={r.status === "void" ? "text-slate-400 line-through" : ""} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </Card>
        )}
        </div>
        {/* The side panel: the contact details, then their files (contracts and the like). */}
        <div className="flex min-w-0 flex-col gap-6">
          <ViewOnly when={!canWrite}>
            <CustomerForm
              title="Details"
              autoFocus={false}
              customerId={c.id}
              initial={{
                name: c.name,
                email: c.email ?? "",
                phone: c.phone ?? "",
                address: c.address ?? "",
                taxId: c.taxId ?? "",
                currency: c.currency,
                isActive: c.isActive,
              }}
              currencies={{
                base: company.baseCurrency,
                foreign: foreignCurrencies,
                locked: hasDocuments ? "Fixed: this customer already has documents in this currency." : undefined,
              }}
            />
          </ViewOnly>
          <Attachments db={db} companyId={companyId} on={{ type: "customer", id: c.id }} canWrite={canWrite} />
        </div>
      </div>
    </>
  );
}
