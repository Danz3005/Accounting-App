import Link from "next/link";
import { inventoryContext } from "@/lib/context";
import { formatQty, getReceipt } from "@/lib/inventory";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso, formatDateTime } from "@/lib/dates";
import { formatRate } from "@/lib/currency/convert";
import { formatMoney, inCurrency } from "@/lib/money";
import { findBillForReceipt } from "@/lib/purchasing";
import { deleteReceiptDraftAction, postReceiptAction } from "@/app/actions/inventory";
import { ActionButton } from "@/components/action-form";
import { Amount, btn, Card, PageHeader, ReceiptStatusBadge, td, tdRight, th, thRight, rowClickable, rowLink, BoxTitle } from "@/components/ui";
import { VoidReceiptForm } from "./receipt-actions";

export const metadata = { title: "Stock receipt" };

export default async function ReceiptPage({ params }: PageProps<"/inventory/receipts/[id]">) {
  const { db, companyId, company, canWrite } = await inventoryContext();
  const id = parseId((await params).id);
  const r = await orNotFound(getReceipt(db, companyId, id));
  const bill = await findBillForReceipt(db, companyId, id);
  // A posted foreign receipt also shows what each line added to stock, in base currency.
  const showBase = Boolean(r.currency) && r.status !== "draft";

  return (
    <>
      <PageHeader
        back={{ href: "/inventory/receipts", label: "Stock receipts" }}
        title={
          <span className="flex items-center gap-3">
            {r.status === "draft" ? "Draft receipt" : `Receipt ${r.label}`}
            <ReceiptStatusBadge status={r.status} />
          </span>
        }
        subtitle={`${r.supplierName} · ${inCurrency(r.total, r.currency)}`}
        actions={
          r.status === "posted" ? (
            canWrite && (
              <Link href={`/supplier-credits/new?receipt=${r.id}`} className={btn.secondary}>
                Return to supplier
              </Link>
            )
          ) : r.status === "draft" ? (
            <>
              {canWrite && (
                <>
                  <ActionButton
                    action={deleteReceiptDraftAction.bind(null, r.id)}
                    variant="danger"
                    confirm="Delete this draft receipt? This cannot be undone."
                  >
                    Delete draft
                  </ActionButton>
                  <Link href={`/inventory/receipts/${r.id}/edit`} className={btn.secondary}>
                    Edit
                  </Link>
                  <ActionButton
                    action={postReceiptAction.bind(null, r.id)}
                    variant="primary"
                    pendingLabel="Posting…"
                    confirm="Post this receipt? The stock is added and the cost is posted to the ledger."
                  >
                    Post receipt
                  </ActionButton>
                </>
              )}
            </>
          ) : null
        }
      />

      {r.status === "draft" && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          This is a draft. No stock has been added and nothing is in the ledger yet.
        </div>
      )}
      {r.journalEntry && (
        <div className="mb-4 rounded-md border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-700">
          Posted as{" "}
          <Link href={`/journal/${r.journalEntry.id}`} className="font-medium underline">
            entry #{r.journalEntry.entryNumber}
          </Link>
          {r.postedAt && ` on ${formatDateTime(r.postedAt)}`}
          {r.postedByName && ` by ${r.postedByName}`}.
          {r.voidEntry && (
            <>
              {" "}Voided by{" "}
              <Link href={`/journal/${r.voidEntry.id}`} className="font-medium underline">
                entry #{r.voidEntry.entryNumber}
              </Link>
              {r.voidedAt && ` on ${formatDateTime(r.voidedAt)}`}.
            </>
          )}
          {bill && (
            <>
              {" "}Owed to the supplier as{" "}
              <Link href={`/bills/${bill.id}`} className="font-medium underline">
                bill {bill.label}
              </Link>
              {bill.status === "void" && " (void)"}.
            </>
          )}
        </div>
      )}

      <BoxTitle>Details</BoxTitle>
      <Card className="mb-6">
        <dl className="grid grid-cols-1 gap-4 p-4 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-[13px] text-slate-600">Date received</dt>
            <dd className="mt-0.5">{formatDate(r.receiptDate)}</dd>
          </div>
          <div>
            <dt className="text-[13px] text-slate-600">Location</dt>
            <dd className="mt-0.5">{r.locationName}</dd>
          </div>
          <div>
            <dt className="text-[13px] text-slate-600">Paid from / owed on</dt>
            <dd className="mt-0.5">
              {r.creditAccount.code} · {r.creditAccount.name}
            </dd>
          </div>
          <div>
            <dt className="text-[13px] text-slate-600">Supplier reference</dt>
            <dd className="mt-0.5">{r.reference || "—"}</dd>
          </div>
        </dl>
        {r.notes && <p className="whitespace-pre-line border-t border-neutral-200 px-4 py-3 text-sm text-neutral-600">{r.notes}</p>}
      </Card>

      <BoxTitle>Items</BoxTitle>
      <Card className="overflow-x-auto">
        <table className="w-full">
          <thead className="border-b border-slate-200">
            <tr>
              <th className={th}>Item</th>
              <th className={thRight}>Quantity</th>
              <th className={thRight}>Unit cost{r.currency ? ` (${r.currency})` : ""}</th>
              <th className={thRight}>Amount{r.currency ? ` (${r.currency})` : ""}</th>
              {showBase && <th className={thRight}>Stock value ({company.baseCurrency})</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {r.lines.map((l) => (
              <tr key={l.id} className={rowClickable}>
                <td className={td}>
                  <Link href={`/items/${l.itemId}`} className={`hover:underline ${rowLink}`}>
                    {l.itemName}
                  </Link>
                  {l.sku && <span className="ml-2 text-xs text-neutral-500">{l.sku}</span>}
                </td>
                <td className={`${tdRight} tabular-nums`}>
                  {formatQty(l.quantity)} <span className="text-xs text-neutral-500">{l.unit}</span>
                </td>
                <td className={tdRight}>
                  <span className="tabular-nums">{formatMoney(l.unitCost)}</span>
                </td>
                <td className={tdRight}>
                  <Amount value={l.amount} />
                </td>
                {showBase && (
                  <td className={tdRight}>
                    <Amount value={l.baseAmount} />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-neutral-200">
            <tr>
              <td colSpan={3} className={`${tdRight} font-semibold`}>
                Total
              </td>
              <td className={`${tdRight} font-semibold`}>
                <Amount currency={r.currency} value={r.total} />
              </td>
              {showBase && (
                <td className={`${tdRight} font-semibold`}>
                  <Amount value={r.baseTotal} />
                </td>
              )}
            </tr>
            {r.currency && (
              <tr>
                <td colSpan={showBase ? 5 : 4} className={`${tdRight} text-xs text-neutral-500`}>
                  {showBase
                    ? `Booked at 1 ${r.currency} = ${formatRate(r.exchangeRate ?? "0")} ${company.baseCurrency}`
                    : r.exchangeRate
                      ? `Rate ${formatRate(r.exchangeRate)}`
                      : "Takes the rate table's rate when posted"}
                </td>
              </tr>
            )}
          </tfoot>
        </table>
      </Card>

      {r.status === "posted" && canWrite && (
        <Card className="mt-6 p-4">
          <h2 className="mb-3 text-sm font-semibold">Void this receipt</h2>
          {bill && (
            <p className="mb-3 text-sm text-neutral-500">
              Voiding also voids bill {bill.label}. A receipt whose bill has payments can&apos;t be voided: void the
              supplier payments first.
            </p>
          )}
          <VoidReceiptForm receiptId={r.id} defaultDate={todayIso()} />
        </Card>
      )}
    </>
  );
}
