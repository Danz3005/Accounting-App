import Link from "next/link";
import { CATALOG_ENABLED } from "@/lib/catalog/enabled";
import { ledgerContext } from "@/lib/context";
import { formatDate, todayIso, formatDateTime } from "@/lib/dates";
import { orNotFound, parseId } from "@/lib/load";
import { formatRate } from "@/lib/currency/convert";
import { formatMoney, inCurrency, money } from "@/lib/money";
import { getSupplierCredit } from "@/lib/purchasing";
import { deleteSupplierCreditDraftAction, postSupplierCreditAction, voidSupplierCreditAction } from "@/app/actions/supplier-credits";
import { ActionButton } from "@/components/action-form";
import { VoidForm } from "@/components/void-form";
import { Amount, Badge, btn, Card, PageHeader, rowClickable, rowLink, SupplierCreditStatusBadge, TableScroll, td, tdRight, th, thRight } from "@/components/ui";

function plain(stored: string, minDecimals = 0) {
  const d = money(stored);
  return d.toFixed(Math.max(minDecimals, d.decimalPlaces()));
}

export const metadata = { title: "Supplier credit note" };

export default async function SupplierCreditPage({ params }: PageProps<"/supplier-credits/[id]">) {
  const { db, companyId, company, canWrite } = await ledgerContext();
  const id = parseId((await params).id);
  const sc = await orNotFound(getSupplierCredit(db, companyId, id));
  const today = todayIso();
  const posted = sc.status === "posted";
  const hasUnused = posted && money(sc.unused).gt(0);
  const postedRefunds = sc.refunds.filter((r) => r.status === "posted");
  const showTax = sc.lines.some((l) => l.taxCode !== null || !money(l.taxRate).isZero());
  const source = `credit-note:${sc.id}`;
  const returning = sc.lines.some((l) => l.returnFromStock);
  const difference = sc.returned?.difference ? money(sc.returned.difference) : null;

  return (
    <>
      <PageHeader
        back={{ href: "/supplier-credits", label: "Supplier credit notes" }}
        title={
          <span className="flex items-center gap-3">
            {sc.status === "draft" ? "Draft supplier credit note" : `Supplier credit note ${sc.label}`}
            <SupplierCreditStatusBadge status={sc.status} unused={sc.unused} />
            {sc.isOpening && <Badge tone="info">Opening balance</Badge>}
          </span>
        }
        subtitle={`${sc.supplier.name}${sc.supplierReference ? ` · their credit note ${sc.supplierReference}` : ""} · ${sc.currency ?? company.baseCurrency} ${formatMoney(sc.total)}`}
        actions={
          <>
            {hasUnused && canWrite && (
              <>
                <Link href={`/supplier-refunds/new?source=${source}`} className={btn.secondary}>
                  Record refund
                </Link>
                <Link href={`/suppliers/${sc.supplier.id}/apply-credit?source=${source}`} className={btn.primary}>
                  Apply credit
                </Link>
              </>
            )}
            {sc.status === "draft" && canWrite && (
              <>
                <ActionButton
                  action={deleteSupplierCreditDraftAction.bind(null, sc.id)}
                  variant="danger"
                  confirm="Delete this draft credit note? This cannot be undone."
                >
                  Delete draft
                </ActionButton>
                <Link href={`/supplier-credits/${sc.id}/edit`} className={btn.secondary}>
                  Edit
                </Link>
                <ActionButton
                  action={postSupplierCreditAction.bind(null, sc.id)}
                  variant="primary"
                  pendingLabel="Posting…"
                  confirm="Post this credit note? It gets a number, is posted to the ledger and can no longer be edited."
                >
                  Post credit note
                </ActionButton>
              </>
            )}
          </>
        }
      />

      {sc.status === "draft" && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          This is a draft. It has no number and nothing is in the ledger yet. Post it to reduce what you owe
          {sc.bill ? ` on ${sc.bill.label}` : " the supplier"}
          {returning ? `, and to take the returned goods out of stock${sc.location ? ` at ${sc.location.name}` : ""}` : ""}.
        </div>
      )}
      {sc.journalEntry && (
        <div className="mb-4 rounded-md border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-700">
          Posted to the ledger as{" "}
          <Link href={`/journal/${sc.journalEntry.id}`} className="font-medium underline">
            entry #{sc.journalEntry.entryNumber}
          </Link>
          {sc.postedAt && (
            <>
              {" "}on {formatDateTime(sc.postedAt)}
              {sc.postedByName && ` by ${sc.postedByName}`}
            </>
          )}
          .
          {sc.voidEntry && (
            <>
              {" "}Voided by{" "}
              <Link href={`/journal/${sc.voidEntry.id}`} className="font-medium underline">
                entry #{sc.voidEntry.entryNumber}
              </Link>
              {sc.voidedAt && ` on ${formatDateTime(sc.voidedAt)}`}
              {sc.voidedByName && ` by ${sc.voidedByName}`}.
            </>
          )}
        </div>
      )}

      <Card className="relative overflow-hidden p-6">
        {sc.status === "void" && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="-rotate-12 rounded-lg border-8 border-red-300/70 px-8 py-2 text-7xl font-bold tracking-widest text-red-300/70">
              VOID
            </span>
          </div>
        )}
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
          <div>
            <div className="text-[13px] font-medium text-slate-600">From</div>
            <Link href={`/suppliers/${sc.supplier.id}`} className="mt-1 block font-medium text-slate-900 hover:underline">
              {sc.supplier.name}
            </Link>
            {sc.supplier.email && <div className="text-sm text-neutral-700">{sc.supplier.email}</div>}
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 self-start text-sm sm:justify-self-end">
            <dt className="text-neutral-500">Credit note date</dt>
            <dd className="text-right font-medium">{formatDate(sc.creditDate)}</dd>
            {sc.bill && (
              <>
                <dt className="text-neutral-500">Credits bill</dt>
                <dd className="text-right font-medium">
                  <Link href={`/bills/${sc.bill.id}`} className="underline">
                    {sc.bill.label}
                  </Link>
                </dd>
              </>
            )}
            {sc.supplierReference && (
              <>
                <dt className="text-neutral-500">Their credit note</dt>
                <dd className="text-right font-medium">{sc.supplierReference}</dd>
              </>
            )}
            {returning && sc.location && (
              <>
                <dt className="text-neutral-500">Returned from</dt>
                <dd className="text-right font-medium">{sc.location.name}</dd>
              </>
            )}
          </dl>
        </div>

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
              {sc.lines.map((l) => (
                <tr key={l.id} className="align-top">
                  <td className="py-2.5 pr-1.5 sm:pr-3 text-slate-900">
                    {l.description}
                    {l.returnFromStock ? (
                      <div className="text-xs text-slate-400">
                        Returned from stock
                        {l.itemId && (
                          <>
                            {" · "}
                            {CATALOG_ENABLED ? (
                              <Link href={`/items/${l.itemId}`} className="hover:underline">
                                {l.itemName}
                              </Link>
                            ) : (
                              l.itemName
                            )}
                          </>
                        )}
                      </div>
                    ) : (
                      <div className="text-xs text-slate-400">
                        {l.accountCode} · {l.accountName}
                      </div>
                    )}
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
              <dd className="tabular-nums">{formatMoney(sc.subtotal)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-neutral-500">Tax (given back)</dt>
              <dd className="tabular-nums">{formatMoney(sc.taxTotal)}</dd>
            </div>
            <div className="flex justify-between border-t-2 border-neutral-200 pt-2 text-base font-semibold">
              <dt>Total credit</dt>
              <dd className="tabular-nums">
                {sc.currency ?? company.baseCurrency} {formatMoney(sc.total)}
              </dd>
            </div>
            {sc.currency && (
              <div className="flex justify-between text-xs text-neutral-500">
                {sc.status === "draft" ? (
                  <>
                    <dt>Exchange rate</dt>
                    <dd className="tabular-nums">
                      {sc.exchangeRate ? formatRate(sc.exchangeRate) : sc.bill ? `the rate of ${sc.bill.label}` : "rate table's, when posted"}
                    </dd>
                  </>
                ) : (
                  <>
                    <dt>
                      In {company.baseCurrency} at {sc.exchangeRate ? formatRate(sc.exchangeRate) : "–"}
                    </dt>
                    <dd className="tabular-nums">{formatMoney(sc.baseTotal)}</dd>
                  </>
                )}
              </div>
            )}
          </dl>
        </div>

        {sc.returned && (
          <p className="mt-6 border-t border-neutral-200 pt-4 text-sm text-neutral-600">
            The returned goods left stock at their average cost:{" "}
            <span className="font-medium text-neutral-900">
              {company.baseCurrency} {formatMoney(sc.returned.value)}
            </span>{" "}
            came out of Inventory.
            {difference && !difference.isZero() && (
              <>
                {" "}The supplier credited {formatMoney(difference.abs())} {difference.gt(0) ? "more" : "less"} than that, which
                is in Inventory adjustments as a {difference.gt(0) ? "gain" : "loss"}.
              </>
            )}
            {sc.status === "void" && " Voiding put them back at the same value."}
          </p>
        )}

        {sc.notes && (
          <div className="mt-6 border-t border-slate-200 pt-4">
            <div className="text-[13px] font-medium text-slate-600">Notes</div>
            <p className="mt-1 whitespace-pre-line text-sm text-slate-700">{sc.notes}</p>
          </div>
        )}
      </Card>

      {sc.status !== "draft" && (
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
              {sc.allocations.map((a, i) => (
                <tr key={`a${i}`} className={rowClickable}>
                  <td className={td}>
                    Applied to{" "}
                    <Link href={`/bills/${a.billId}`} className={`font-medium hover:underline ${rowLink}`}>
                      {a.label}
                    </Link>
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(a.appliedDate)}</td>
                  <td className={tdRight}>
                    <Amount currency={sc.currency} value={a.amount} />
                  </td>
                </tr>
              ))}
              {sc.refunds.map((r) => (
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
                  <td className={tdRight}>
                    <Amount currency={sc.currency} value={r.amount} className={r.status === "void" ? "text-neutral-400 line-through" : ""} />
                  </td>
                </tr>
              ))}
              {sc.allocations.length === 0 && sc.refunds.length === 0 && (
                <tr>
                  <td colSpan={3} className={`${td} text-neutral-500`}>
                    {posted ? "Not used yet." : "Nothing: the credit note is void."}
                  </td>
                </tr>
              )}
            </tbody>
            {posted && (
              <tfoot className="border-t border-neutral-200">
                <tr>
                  <td colSpan={2} className={`${tdRight} font-semibold`}>
                    Unused credit
                  </td>
                  <td className={`${tdRight} font-semibold`}>
                    <Amount currency={sc.currency} value={sc.unused} />
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </Card>
      )}

      {posted && canWrite && (
        <Card className="mt-6 p-4">
          <h2 className="text-sm font-semibold">Cancel this credit note</h2>
          {postedRefunds.length > 0 ? (
            <p className="mt-1 text-sm text-neutral-500">
              {inCurrency(sc.refunded, sc.currency)} of this credit was refunded. To cancel the credit note, void its refunds first.
            </p>
          ) : (
            <>
              <p className="mt-1 text-sm text-neutral-500">
                Posted credit notes cannot be edited or deleted. Voiding posts a reversing entry and the bills it settled
                are owed again.
                {sc.returned && " The returned goods come back into stock, which works only while none of them has moved since."}
              </p>
              <VoidForm
                action={voidSupplierCreditAction.bind(null, sc.id)}
                defaultDate={today < sc.creditDate ? sc.creditDate : today}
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
