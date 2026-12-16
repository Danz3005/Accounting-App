import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { formatDate, todayIso, formatDateTime } from "@/lib/dates";
import { PAYMENT_METHOD_LABELS } from "@/lib/invoicing/payments";
import { orNotFound, parseId } from "@/lib/load";
import { formatRate } from "@/lib/currency/convert";
import { formatMoney, inCurrency, money, sum } from "@/lib/money";
import { creditsForBill, getBill, listSupplierCredits, paymentsForBill } from "@/lib/purchasing";
import { deleteBillDraftAction, postBillAction, voidBillAction } from "@/app/actions/purchasing";
import { ActionButton } from "@/components/action-form";
import { Attachments } from "@/components/attachments";
import { Amount, Badge, BillStatusBadge, btn, Card, PageHeader, td, tdRight, th, thRight, TableScroll, rowClickable, rowLink } from "@/components/ui";
import { VoidForm } from "@/components/void-form";
import { INVENTORY_ENABLED } from "@/lib/inventory/enabled";

function plain(stored: string, minDecimals = 0) {
  const d = money(stored);
  return d.toFixed(Math.max(minDecimals, d.decimalPlaces()));
}

export const metadata = { title: "Bill" };

export default async function BillPage({ params }: PageProps<"/bills/[id]">) {
  const { db, companyId, company, canWrite } = await ledgerContext();
  const id = parseId((await params).id);
  const bill = await orNotFound(getBill(db, companyId, id));
  const today = todayIso();
  const [payments, credits, creditNotes] = await Promise.all([
    paymentsForBill(db, companyId, id),
    creditsForBill(db, companyId, id),
    listSupplierCredits(db, companyId, { billId: id }),
  ]);
  // Credit notes written for this bill (posted ones block voiding), and what any credit settled of it.
  const linkedPosted = creditNotes.filter((c) => c.status === "posted");
  const appliedFrom = (creditId: number) => sum(credits.filter((c) => c.id === creditId).map((c) => money(c.amount))).toFixed(4);
  // One row per credit note: those written for this bill, then others whose credit was applied to it.
  const creditRows = [
    ...creditNotes.map((c) => ({
      id: c.id,
      label: c.status === "draft" ? "Draft credit note" : c.label,
      status: c.status,
      date: c.creditDate,
      total: c.total as string | null,
      applied: appliedFrom(c.id),
      forThisBill: true,
    })),
    ...credits
      .filter((c, i) => !creditNotes.some((n) => n.id === c.id) && credits.findIndex((x) => x.id === c.id) === i)
      .map((c) => ({
        id: c.id,
        label: c.label,
        status: c.status,
        date: c.appliedDate,
        total: null as string | null,
        applied: appliedFrom(c.id),
        forThisBill: false,
      })),
  ];
  const posted = bill.status === "posted";
  const owing = money(bill.balanceDue).gt(0);
  const hasPaid = money(bill.amountPaid).gt(0);
  const overdue = bill.status === "posted" && owing && bill.dueDate < today;
  const showTax = bill.lines.some((l) => l.taxCode !== null || !money(l.taxRate).isZero());

  return (
    <>
      <PageHeader
        back={{ href: "/bills", label: "Bills" }}
        title={
          <span className="flex items-center gap-3">
            {bill.status === "draft" ? "Draft bill" : `Bill ${bill.label}`}
            <BillStatusBadge status={bill.status} overdue={overdue} total={bill.total} balance={bill.balanceDue} />
            {bill.isOpening && <Badge tone="info">Opening balance</Badge>}
          </span>
        }
        subtitle={`${bill.supplier.name}${bill.supplierReference ? ` · their invoice ${bill.supplierReference}` : ""} · ${bill.currency ?? company.baseCurrency} ${formatMoney(bill.total)}`}
        actions={
          <>
            {posted && canWrite && (
              <Link href={`/supplier-credits/new?bill=${bill.id}`} className={btn.secondary}>
                Credit note
              </Link>
            )}
            {posted && owing && canWrite && (
              <Link href={`/supplier-payments/new?supplier=${bill.supplierId}&bill=${bill.id}`} className={btn.primary}>
                Pay bill
              </Link>
            )}
            {bill.status === "draft" && canWrite && (
              <>
                <ActionButton
                  action={deleteBillDraftAction.bind(null, bill.id)}
                  variant="danger"
                  confirm="Delete this draft bill? This cannot be undone."
                >
                  Delete draft
                </ActionButton>
                <Link href={`/bills/${bill.id}/edit`} className={btn.secondary}>
                  Edit
                </Link>
                <ActionButton
                  action={postBillAction.bind(null, bill.id)}
                  variant="primary"
                  pendingLabel="Posting…"
                  confirm="Post this bill? It gets a number, is posted to the ledger and can no longer be edited."
                >
                  Post bill
                </ActionButton>
              </>
            )}
          </>
        }
      />

      {bill.status === "draft" && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          This is a draft. It has no number and nothing is in the ledger yet. Post it to record what you owe.
        </div>
      )}
      {bill.receipt && (
        <div className="mb-4 rounded-md border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-700">
          Created by posting stock receipt{" "}
          {INVENTORY_ENABLED ? (
            <Link href={`/inventory/receipts/${bill.receipt.id}`} className="font-medium underline">
              {bill.receipt.label}
            </Link>
          ) : (
            <span className="font-medium">{bill.receipt.label}</span>
          )}{" "}
          on account. It shares the receipt&apos;s journal entry, and is voided by voiding the receipt.
        </div>
      )}
      {bill.journalEntry && (
        <div className="mb-4 rounded-md border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-700">
          Posted to the ledger as{" "}
          <Link href={`/journal/${bill.journalEntry.id}`} className="font-medium underline">
            entry #{bill.journalEntry.entryNumber}
          </Link>
          {bill.postedAt && (
            <>
              {" "}on {formatDateTime(bill.postedAt)}
              {bill.postedByName && ` by ${bill.postedByName}`}
            </>
          )}
          .
          {bill.voidEntry && (
            <>
              {" "}Voided by{" "}
              <Link href={`/journal/${bill.voidEntry.id}`} className="font-medium underline">
                entry #{bill.voidEntry.entryNumber}
              </Link>
              {bill.voidedAt && ` on ${formatDateTime(bill.voidedAt)}`}.
            </>
          )}
        </div>
      )}

      <Card className="relative overflow-hidden p-6">
        {bill.status === "void" && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="-rotate-12 rounded-lg border-8 border-red-300/70 px-8 py-2 text-7xl font-bold tracking-widest text-red-300/70">
              VOID
            </span>
          </div>
        )}
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
          <div>
            <div className="text-[13px] font-medium text-slate-600">From</div>
            <Link href={`/suppliers/${bill.supplier.id}`} className="mt-1 block font-medium text-slate-900 hover:underline">
              {bill.supplier.name}
            </Link>
            {bill.supplier.email && <div className="text-sm text-neutral-700">{bill.supplier.email}</div>}
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 self-start text-sm sm:justify-self-end">
            <dt className="text-neutral-500">Bill date</dt>
            <dd className="text-right font-medium">{formatDate(bill.billDate)}</dd>
            <dt className="text-neutral-500">Due date</dt>
            <dd className={`text-right font-medium ${overdue ? "text-red-700" : ""}`}>{formatDate(bill.dueDate)}</dd>
            {bill.supplierReference && (
              <>
                <dt className="text-neutral-500">Their invoice</dt>
                <dd className="text-right font-medium">{bill.supplierReference}</dd>
              </>
            )}
          </dl>
        </div>

        {bill.receipt ? (
          <TableScroll className="mt-6">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b-2 border-slate-200 text-left text-[13px] font-medium text-slate-600">
                  <th className="py-2 pr-1.5 sm:pr-3">Item received</th>
                  <th className="px-1.5 sm:px-3 py-2 text-right">Qty</th>
                  <th className="px-1.5 sm:px-3 py-2 text-right">Unit cost</th>
                  <th className="py-2 pl-1.5 sm:pl-3 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {bill.receiptLines.map((l) => (
                  <tr key={l.lineNo}>
                    <td className="py-2.5 pr-1.5 sm:pr-3 text-slate-900">
                      {l.sku && <span className="mr-2 text-slate-400">{l.sku}</span>}
                      {l.itemName}
                      <div className="text-xs text-slate-400">Inventory</div>
                    </td>
                    <td className="px-1.5 sm:px-3 py-2.5 text-right tabular-nums">
                      {plain(l.quantity)} {l.unit}
                    </td>
                    <td className="px-1.5 sm:px-3 py-2.5 text-right tabular-nums">{formatMoney(plain(l.unitCost, 2))}</td>
                    <td className="py-2.5 pl-1.5 sm:pl-3 text-right tabular-nums">
                      <Amount value={l.amount} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        ) : (
          <TableScroll className="mt-6">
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
                {bill.lines.map((l) => (
                  <tr key={l.id} className="align-top">
                    <td className="py-2.5 pr-1.5 sm:pr-3 text-slate-900">
                      {l.description}
                      <div className="text-xs text-slate-400">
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
        )}

        <div className="mt-4 flex justify-end">
          <dl className="w-full max-w-64 space-y-1 text-sm">
            <div className="flex justify-between">
              <dt className="text-neutral-500">Subtotal</dt>
              <dd className="tabular-nums">{formatMoney(bill.subtotal)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-neutral-500">Tax (reclaimable)</dt>
              <dd className="tabular-nums">{formatMoney(bill.taxTotal)}</dd>
            </div>
            <div className="flex justify-between border-t-2 border-neutral-200 pt-2 text-base font-semibold">
              <dt>Total</dt>
              <dd className="tabular-nums">
                {bill.currency ?? company.baseCurrency} {formatMoney(bill.total)}
              </dd>
            </div>
            {bill.currency && (
              <div className="flex justify-between text-xs text-neutral-500">
                {bill.status === "draft" ? (
                  <>
                    <dt>Exchange rate</dt>
                    <dd className="tabular-nums">
                      {bill.exchangeRate ? formatRate(bill.exchangeRate) : "rate table's, when posted"}
                    </dd>
                  </>
                ) : (
                  <>
                    <dt>
                      In {company.baseCurrency} at {bill.exchangeRate ? formatRate(bill.exchangeRate) : "–"}
                    </dt>
                    <dd className="tabular-nums">{formatMoney(bill.baseTotal)}</dd>
                  </>
                )}
              </div>
            )}
            {hasPaid && (
              <>
                <div className="flex justify-between">
                  <dt className="text-neutral-500">{credits.length > 0 ? "Paid and credited" : "Paid"}</dt>
                  <dd className="tabular-nums">−{formatMoney(bill.amountPaid)}</dd>
                </div>
                <div className="flex justify-between border-t border-neutral-200 pt-2 text-base font-semibold">
                  <dt>Balance due</dt>
                  <dd className="tabular-nums">
                    {bill.currency ?? company.baseCurrency} {formatMoney(bill.balanceDue)}
                  </dd>
                </div>
              </>
            )}
          </dl>
        </div>

        {bill.notes && (
          <div className="mt-6 border-t border-slate-200 pt-4">
            <div className="text-[13px] font-medium text-slate-600">Notes</div>
            <p className="mt-1 whitespace-pre-line text-sm text-slate-700">{bill.notes}</p>
          </div>
        )}
      </Card>

      <Attachments
        db={db}
        companyId={companyId}
        on={{ type: "bill", id: bill.id }}
        canWrite={canWrite}
        lockedAs={bill.status === "draft" ? null : `${bill.status} bill`}
        className="mt-6"
      />

      {payments.length > 0 && (
        <Card className="mt-6">
          <h2 className="border-b border-slate-200 px-4 py-3 text-sm font-semibold">Payments</h2>
          <TableScroll>
            <table className="w-full">
              <thead className="border-b border-slate-200">
                <tr>
                  <th className={th}>Payment</th>
                  <th className={th}>Date</th>
                  <th className={th}>Method</th>
                  <th className={thRight}>Applied</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payments.map((p) => (
                  <tr key={p.id} className={rowClickable}>
                    <td className={td}>
                      <Link href={`/supplier-payments/${p.id}`} className={`font-medium hover:underline ${rowLink}`}>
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
          </TableScroll>
        </Card>
      )}

      {creditRows.length > 0 && (
        <Card className="mt-6">
          <h2 className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">Credit notes</h2>
          <table className="w-full">
            <thead className="border-b border-slate-200">
              <tr>
                <th className={th}>Credit note</th>
                <th className={th}>Date</th>
                <th className={thRight}>Credit note total</th>
                <th className={thRight}>Applied to this bill</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {creditRows.map((c) => (
                <tr key={c.id}>
                  <td className={td}>
                    <Link href={`/supplier-credits/${c.id}`} className="font-medium hover:underline">
                      {c.label}
                    </Link>
                    {c.forThisBill && <span className="ml-2 text-xs text-neutral-500">for this bill</span>}
                    {c.status !== "posted" && (
                      <span className="ml-2">
                        <Badge tone={c.status === "draft" ? "pending" : "neutral"}>{c.status === "draft" ? "Draft" : "Void"}</Badge>
                      </span>
                    )}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(c.date)}</td>
                  <td className={tdRight}>
                    {c.total && <Amount value={c.total} className={c.status === "void" ? "text-neutral-400 line-through" : ""} />}
                  </td>
                  <td className={tdRight}>{c.status === "posted" && <Amount value={c.applied} blankZero />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {bill.status === "posted" && canWrite && (
        <Card className="mt-6 p-4">
          <h2 className="text-sm font-semibold">Cancel this bill</h2>
          {bill.receipt ? (
            <p className="mt-1 text-sm text-neutral-500">
              This bill belongs to stock receipt{" "}
              {INVENTORY_ENABLED ? (
                <Link href={`/inventory/receipts/${bill.receipt.id}`} className="underline">
                  {bill.receipt.label}
                </Link>
              ) : (
                bill.receipt.label
              )}
              . Void the receipt to cancel both
              {hasPaid || linkedPosted.length > 0 ? ", after voiding the payments and credit notes on this bill" : ""}.
            </p>
          ) : linkedPosted.length > 0 ? (
            <p className="mt-1 text-sm text-neutral-500">
              Credit note {linkedPosted.map((c) => c.label).join(", ")} credits this bill. To cancel the bill, void the
              credit note first.
            </p>
          ) : hasPaid ? (
            <p className="mt-1 text-sm text-neutral-500">
              {inCurrency(bill.amountPaid, bill.currency)} has been paid or credited on this bill. To cancel it, void its
              payments (and the credit notes applied to it) first.
            </p>
          ) : (
            <>
              <p className="mt-1 text-sm text-neutral-500">
                Posted bills cannot be edited or deleted. Voiding posts a reversing entry and keeps the bill on file,
                marked void, with its number.
              </p>
              <VoidForm
                action={voidBillAction.bind(null, bill.id)}
                defaultDate={today < bill.billDate ? bill.billDate : today}
                buttonLabel="Void bill"
                confirm="Void this bill? A reversing entry is posted and the bill is kept as void."
              />
            </>
          )}
        </Card>
      )}
    </>
  );
}
