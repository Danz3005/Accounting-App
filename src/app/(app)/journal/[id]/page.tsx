import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { getEntry } from "@/lib/ledger";
import { findCreditNoteForEntry, findInvoiceForEntry, findPaymentForEntry, findRefundForEntry } from "@/lib/invoicing";
import { findStockDocumentForEntry } from "@/lib/inventory";
import { findBillForEntry, findSupplierCreditForEntry, findSupplierPaymentForEntry, findSupplierRefundForEntry } from "@/lib/purchasing";
import { clearedLines } from "@/lib/banking";
import { BANKING_ENABLED } from "@/lib/banking/enabled";
import { findOpeningBalanceForEntry } from "@/lib/opening";
import { findDepreciationRunForEntry } from "@/lib/assets";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso } from "@/lib/dates";
import { deleteDraftAction, postEntryAction } from "@/app/actions/ledger";
import { ActionButton } from "@/components/action-form";
import { Amount, Badge, btn, Card, PageHeader, StatusBadge, td, tdRight, th, thRight } from "@/components/ui";
import { ReverseForm } from "./reverse-form";

export default async function EntryPage({ params }: PageProps<"/journal/[id]">) {
  const { db, companyId, canWrite } = await ledgerContext();
  const id = parseId((await params).id);
  const e = await orNotFound(getEntry(db, companyId, id));
  const [invoice, stockDoc, payment, bill, supplierPayment, creditNote, refund, supplierCredit, supplierRefund, opening, depreciation, cleared] = await Promise.all([
    findInvoiceForEntry(db, companyId, id),
    findStockDocumentForEntry(db, companyId, id),
    findPaymentForEntry(db, companyId, id),
    findBillForEntry(db, companyId, id),
    findSupplierPaymentForEntry(db, companyId, id),
    findCreditNoteForEntry(db, companyId, id),
    findRefundForEntry(db, companyId, id),
    findSupplierCreditForEntry(db, companyId, id),
    findSupplierRefundForEntry(db, companyId, id),
    findOpeningBalanceForEntry(db, companyId, id),
    findDepreciationRunForEntry(db, companyId, id),
    clearedLines(
      db,
      companyId,
      e.lines.map((l) => l.id),
    ),
  ]);
  const balanced = e.totalDebit === e.totalCredit && e.lines.length >= 2;

  return (
    <>
      <PageHeader
        back={{ href: "/journal", label: "Journal" }}
        title={
          <span className="flex items-center gap-3">
            {e.entryNumber ? `Entry #${e.entryNumber}` : "Draft entry"}
            <StatusBadge status={e.status} reversed={Boolean(e.reversedBy)} />
          </span>
        }
        subtitle={e.description}
        actions={
          e.status === "draft" ? (
            <>
              {canWrite && (
                <>
                  <ActionButton
                    action={deleteDraftAction.bind(null, e.id)}
                    variant="danger"
                    confirm="Delete this draft? This cannot be undone."
                  >
                    Delete draft
                  </ActionButton>
                  <Link href={`/journal/${e.id}/edit`} className={btn.secondary}>
                    Edit
                  </Link>
                  <ActionButton action={postEntryAction.bind(null, e.id)} variant="primary" pendingLabel="Posting…">
                    Post entry
                  </ActionButton>
                </>
              )}
            </>
          ) : null
        }
      />

      {e.status === "draft" && !balanced && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          This draft is not balanced yet. Edit it so debits equal credits before posting.
        </div>
      )}
      {opening && (
        <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Posted by the{" "}
          <Link href="/settings/opening-balances" className="font-medium underline">
            opening balances of {formatDate(opening.openingDate)}
          </Link>
          .{!e.reversalOf && opening.status === "posted" && " To cancel it, void them there."}
        </div>
      )}
      {depreciation && (
        <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Posted by depreciation run{" "}
          <Link href={`/assets/depreciation/${depreciation.id}`} className="font-medium underline">
            {depreciation.label}
          </Link>
          .{!e.reversalOf && depreciation.status === "posted" && " To cancel it, void the run."}
        </div>
      )}
      {invoice && (
        <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Posted by{" "}
          <Link href={`/invoices/${invoice.id}`} className="font-medium underline">
            invoice {invoice.label}
          </Link>
          .{!e.reversalOf && invoice.status === "issued" && " To cancel it, void the invoice."}
        </div>
      )}
      {payment && (
        <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Posted by{" "}
          <Link href={`/payments/${payment.id}`} className="font-medium underline">
            payment {payment.label}
          </Link>
          .{!e.reversalOf && payment.status === "posted" && " To cancel it, void the payment."}
        </div>
      )}
      {creditNote && (
        <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Posted by{" "}
          <Link href={`/credit-notes/${creditNote.id}`} className="font-medium underline">
            credit note {creditNote.label}
          </Link>
          .{!e.reversalOf && creditNote.status === "issued" && " To cancel it, void the credit note."}
        </div>
      )}
      {refund && (
        <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Posted by{" "}
          <Link href={`/refunds/${refund.id}`} className="font-medium underline">
            refund {refund.label}
          </Link>
          .{!e.reversalOf && refund.status === "posted" && " To cancel it, void the refund."}
        </div>
      )}
      {bill && !stockDoc && (
        <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Posted by{" "}
          <Link href={`/bills/${bill.id}`} className="font-medium underline">
            bill {bill.label}
          </Link>
          .{!e.reversalOf && bill.status === "posted" && " To cancel it, void the bill."}
        </div>
      )}
      {supplierPayment && (
        <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Posted by{" "}
          <Link href={`/supplier-payments/${supplierPayment.id}`} className="font-medium underline">
            supplier payment {supplierPayment.label}
          </Link>
          .{!e.reversalOf && supplierPayment.status === "posted" && " To cancel it, void the payment."}
        </div>
      )}
      {supplierCredit && (
        <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Posted by{" "}
          <Link href={`/supplier-credits/${supplierCredit.id}`} className="font-medium underline">
            supplier credit note {supplierCredit.label}
          </Link>
          .{!e.reversalOf && supplierCredit.status === "posted" && " To cancel it, void the credit note."}
        </div>
      )}
      {supplierRefund && (
        <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Posted by{" "}
          <Link href={`/supplier-refunds/${supplierRefund.id}`} className="font-medium underline">
            supplier refund {supplierRefund.label}
          </Link>
          .{!e.reversalOf && supplierRefund.status === "posted" && " To cancel it, void the refund."}
        </div>
      )}
      {stockDoc && (
        <div className="mb-4 rounded-md border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          Posted by{" "}
          <Link href={stockDoc.href} className="font-medium underline">
            {stockDoc.label}
          </Link>
          .{!e.reversalOf && stockDoc.hint && ` ${stockDoc.hint}`}
          {bill && (
            <>
              {" "}It is also{" "}
              <Link href={`/bills/${bill.id}`} className="font-medium underline">
                bill {bill.label}
              </Link>
              , owed to the supplier.
            </>
          )}
        </div>
      )}
      {e.reversalOf && (
        <div className="mb-4 rounded-md border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
          This entry reverses{" "}
          <Link href={`/journal/${e.reversalOf.id}`} className="font-medium underline">
            entry #{e.reversalOf.entryNumber}
          </Link>
          .
        </div>
      )}
      {e.reversedBy && (
        <div className="mb-4 rounded-md border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
          Reversed by{" "}
          <Link href={`/journal/${e.reversedBy.id}`} className="font-medium underline">
            entry #{e.reversedBy.entryNumber}
          </Link>
          .
        </div>
      )}

      <Card className="mb-6">
        <dl className="grid grid-cols-2 gap-4 p-4 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Date</dt>
            <dd className="mt-0.5 font-medium">{formatDate(e.entryDate)}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Reference</dt>
            <dd className="mt-0.5 font-medium">{e.reference || "—"}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Posted</dt>
            <dd className="mt-0.5 font-medium">{e.postedAt ? e.postedAt.toLocaleString("en-US") : "—"}</dd>
            {e.postedBy && <dd className="text-xs text-slate-500">by {e.postedBy.name}</dd>}
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide text-slate-500">Created</dt>
            <dd className="mt-0.5 font-medium">{e.createdAt.toLocaleString("en-US")}</dd>
            {e.createdBy && <dd className="text-xs text-slate-500">by {e.createdBy.name}</dd>}
          </div>
        </dl>
      </Card>

      <Card>
        <table className="w-full">
          <thead className="bg-slate-50">
            <tr>
              <th className={th}>Account</th>
              <th className={th}>Memo</th>
              <th className={thRight}>Debit</th>
              <th className={thRight}>Credit</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {e.lines.map((l) => (
              <tr key={l.id}>
                <td className={td}>
                  <Link href={`/accounts/${l.accountId}`} className="hover:underline">
                    <span className="tabular-nums text-slate-500">{l.accountCode}</span>{" "}
                    <span className={Number(l.credit) > 0 ? "pl-6" : ""}>{l.accountName}</span>
                  </Link>
                </td>
                <td className={`${td} text-slate-500`}>
                  {l.memo}
                  {cleared.has(l.id) && !BANKING_ENABLED && (
                    <span className={l.memo ? "ml-2" : ""}>
                      <Badge tone="green">Reconciled {formatDate(cleared.get(l.id)!.statementDate)}</Badge>
                    </span>
                  )}
                  {cleared.has(l.id) && BANKING_ENABLED && (
                    <Link
                      href={`/banking/${cleared.get(l.id)!.bankAccountId}/reconcile/${cleared.get(l.id)!.reconciliationId}`}
                      className={l.memo ? "ml-2" : ""}
                    >
                      <Badge tone="green">Reconciled {formatDate(cleared.get(l.id)!.statementDate)}</Badge>
                    </Link>
                  )}
                </td>
                {(["debit", "credit"] as const).map((side) => (
                  <td key={side} className={tdRight}>
                    <Amount value={l[side]} blankZero />
                    {/* A foreign line also shows the amount in its own currency. */}
                    {l.currency && l.foreignAmount && Number(l.foreignAmount) > 0 && Number(l[side]) > 0 && (
                      <div className="text-xs text-slate-500">
                        <Amount value={l.foreignAmount} currency={l.currency} />
                      </div>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-semibold">
            <tr>
              <td className={td} colSpan={2}>
                Total
              </td>
              <td className={tdRight}>
                <Amount value={e.totalDebit} />
              </td>
              <td className={tdRight}>
                <Amount value={e.totalCredit} />
              </td>
            </tr>
          </tfoot>
        </table>
      </Card>

      {e.status === "posted" && !e.reversedBy && !e.reversalOf && !invoice && !stockDoc && !payment && !bill && !supplierPayment && !creditNote && !refund && !supplierCredit && !supplierRefund && !opening && !depreciation && canWrite && (
        <Card className="mt-6 p-4">
          <h2 className="text-sm font-semibold">Correct this entry</h2>
          <p className="mt-1 text-sm text-slate-500">
            Posted entries cannot be edited or deleted. To undo it, post a reversing entry that swaps every debit and credit.
          </p>
          <ReverseForm entryId={e.id} defaultDate={todayIso()} />
        </Card>
      )}
    </>
  );
}
