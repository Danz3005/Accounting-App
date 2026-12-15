import Link from "next/link";
import { Attachments } from "@/components/attachments";
import { ledgerContext } from "@/lib/context";
import { formatDate, todayIso } from "@/lib/dates";
import { AGING_BUCKET_LABELS, AGING_BUCKETS } from "@/lib/invoicing/aging";
import { PAYMENT_METHOD_LABELS } from "@/lib/invoicing/payments";
import { orNotFound, parseId } from "@/lib/load";
import { formatMoney, money, sum } from "@/lib/money";
import {
  agedPayables,
  getSupplier,
  listBills,
  listSupplierCredits,
  listSupplierPayments,
  listSupplierRefunds,
  supplierCreditSources,
  supplierHasDocuments,
} from "@/lib/purchasing";
import { SupplierForm } from "@/components/supplier-form";
import {
  Amount,
  Badge,
  BillStatusBadge,
  btn,
  Card,
  EmptyState,
  PageHeader,
  SupplierCreditStatusBadge,
  td,
  tdRight,
  th,
  thRight,
  ViewOnly,
} from "@/components/ui";

export const metadata = { title: "Supplier" };

export default async function SupplierPage({ params }: PageProps<"/suppliers/[id]">) {
  const { db, companyId, company, foreignCurrencies, canWrite } = await ledgerContext();
  const id = parseId((await params).id);
  const s = await orNotFound(getSupplier(db, companyId, id));
  const today = todayIso();
  // Everything on this page is in the supplier's own currency.
  const code = s.currency ? `${s.currency} ` : "";
  const [hasDocuments, bills, payments, aging, credits, creditNotes, refunds] = await Promise.all([
    supplierHasDocuments(db, companyId, id),
    listBills(db, companyId, { supplierId: id, today }),
    listSupplierPayments(db, companyId, { supplierId: id, limit: 20 }),
    agedPayables(db, companyId, { asOf: today, supplierId: id }),
    supplierCreditSources(db, companyId, { supplierId: id }),
    listSupplierCredits(db, companyId, { supplierId: id }),
    listSupplierRefunds(db, companyId, { supplierId: id }),
  ]);
  const owed = aging.suppliers[0];
  const openBalance = sum(bills.map((b) => b.balance));
  const credit = sum(credits.map((c) => money(c.unused)));

  return (
    <>
      <PageHeader
        back={{ href: "/suppliers", label: "Suppliers" }}
        title={s.name}
        subtitle={`You owe ${code}${formatMoney(openBalance)}${credit.gt(0) ? ` · ${code}${formatMoney(credit)} unused credit` : ""}`}
        actions={
          <>
            {openBalance.gt(0) && canWrite && (
              <Link href={`/supplier-payments/new?supplier=${s.id}`} className={btn.secondary}>
                Pay supplier
              </Link>
            )}
            {s.isActive && canWrite && (
              <Link href={`/bills/new?supplier=${s.id}`} className={btn.primary}>
                New bill
              </Link>
            )}
          </>
        }
      />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <ViewOnly when={!canWrite}>
          <SupplierForm
            supplierId={s.id}
            initial={{
              name: s.name,
              email: s.email ?? "",
              phone: s.phone ?? "",
              address: s.address ?? "",
              taxId: s.taxId ?? "",
              paymentTermsDays: String(s.paymentTermsDays),
              currency: s.currency,
              isActive: s.isActive,
            }}
            currencies={{
              base: company.baseCurrency,
              foreign: foreignCurrencies,
              locked: hasDocuments ? "Fixed: this supplier already has documents in this currency." : undefined,
            }}
          />
        </ViewOnly>
        <div className="flex flex-col gap-6">
          {owed && (
            <Card>
              <h2 className="flex items-center justify-between border-b border-slate-200 px-4 py-3 text-sm font-semibold">
                Owed by age
                <Link href="/reports/aged-payables" className="text-xs font-normal text-slate-500 hover:underline">
                  Aged payables →
                </Link>
              </h2>
              <dl className="grid grid-cols-5 divide-x divide-slate-100">
                {AGING_BUCKETS.map((b) => (
                  <div key={b} className="px-4 py-3">
                    <dt className="text-xs uppercase tracking-wide text-slate-500">{AGING_BUCKET_LABELS[b]}</dt>
                    <dd className="mt-1 text-sm font-medium">
                      <Amount value={owed.buckets[b]} />
                    </dd>
                  </div>
                ))}
              </dl>
              {!money(owed.credit).isZero() && (
                <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">
                  Less {formatMoney(owed.credit)} of unused credit: {formatMoney(owed.total)} owed in all.
                </p>
              )}
            </Card>
          )}
          {credits.length > 0 && (
            <Card>
              <h2 className="flex items-center justify-between border-b border-slate-200 px-4 py-3 text-sm font-semibold">
                Credit with this supplier
                {openBalance.gt(0) && canWrite && (
                  <Link href={`/suppliers/${s.id}/apply-credit`} className={btn.secondary}>
                    Apply to bills
                  </Link>
                )}
              </h2>
              <table className="w-full">
                <thead className="bg-slate-50">
                  <tr>
                    <th className={th}>From</th>
                    <th className={th}>Date</th>
                    <th className={thRight}>Unused</th>
                    <th className={thRight} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {credits.map((cr) => (
                    <tr key={cr.key}>
                      <td className={td}>
                        <Link
                          href={cr.type === "payment" ? `/supplier-payments/${cr.id}` : `/supplier-credits/${cr.id}`}
                          className="font-medium text-slate-900 hover:underline"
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
                          <Link href={`/supplier-refunds/new?source=${cr.key}`} className="text-sm text-slate-600 underline hover:text-slate-900">
                            Record refund
                          </Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
          <Card>
            <h2 className="border-b border-slate-200 px-4 py-3 text-sm font-semibold">Bills</h2>
            {bills.length === 0 ? (
              <EmptyState title="No bills from this supplier yet" />
            ) : (
              <table className="w-full">
                <thead className="bg-slate-50">
                  <tr>
                    <th className={th}>Bill</th>
                    <th className={th}>Date</th>
                    <th className={th}>Due</th>
                    <th className={th}>Status</th>
                    <th className={thRight}>Total</th>
                    <th className={thRight}>Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {bills.map((b) => (
                    <tr key={b.id} className="hover:bg-slate-50">
                      <td className={td}>
                        <Link href={`/bills/${b.id}`} className="font-medium text-slate-900 hover:underline">
                          {b.label}
                        </Link>
                        {b.supplierReference && <div className="text-xs text-slate-500">{b.supplierReference}</div>}
                      </td>
                      <td className={`${td} whitespace-nowrap`}>{formatDate(b.billDate)}</td>
                      <td className={`${td} whitespace-nowrap ${b.overdue ? "font-medium text-red-700" : ""}`}>{formatDate(b.dueDate)}</td>
                      <td className={td}>
                        <BillStatusBadge status={b.status} overdue={b.overdue} total={b.total} balance={b.balance} />
                      </td>
                      <td className={tdRight}>
                        <Amount value={b.total} />
                      </td>
                      <td className={tdRight}>
                        <Amount value={b.balance} blankZero />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          {payments.length > 0 && (
            <Card>
              <h2 className="border-b border-slate-200 px-4 py-3 text-sm font-semibold">Recent payments</h2>
              <table className="w-full">
                <thead className="bg-slate-50">
                  <tr>
                    <th className={th}>Payment</th>
                    <th className={th}>Date</th>
                    <th className={th}>Method</th>
                    <th className={thRight}>Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {payments.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className={td}>
                        <Link href={`/supplier-payments/${p.id}`} className="font-medium text-slate-900 hover:underline">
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
          <Card>
            <h2 className="flex items-center justify-between border-b border-slate-200 px-4 py-3 text-sm font-semibold">
              Credit notes and refunds
              {canWrite && (
                <Link href={`/supplier-credits/new?supplier=${s.id}`} className="text-xs font-normal text-slate-500 hover:underline">
                  New credit note →
                </Link>
              )}
            </h2>
            {creditNotes.length === 0 && refunds.length === 0 ? (
              <p className="px-4 py-3 text-sm text-slate-500">None yet.</p>
            ) : (
              <table className="w-full">
                <tbody className="divide-y divide-slate-100">
                  {creditNotes.map((n) => (
                    <tr key={`cn${n.id}`} className="hover:bg-slate-50">
                      <td className={td}>
                        <Link href={`/supplier-credits/${n.id}`} className="font-medium text-slate-900 hover:underline">
                          {n.status === "draft" ? "Draft credit note" : n.label}
                        </Link>
                        {n.billLabel && <span className="ml-2 text-xs text-slate-500">for {n.billLabel}</span>}
                      </td>
                      <td className={`${td} whitespace-nowrap`}>{formatDate(n.creditDate)}</td>
                      <td className={td}>
                        <SupplierCreditStatusBadge status={n.status} unused={n.unused} />
                      </td>
                      <td className={tdRight}>
                        <Amount value={n.total} className={n.status === "void" ? "text-slate-400 line-through" : ""} />
                      </td>
                    </tr>
                  ))}
                  {refunds.map((r) => (
                    <tr key={`rf${r.id}`} className="hover:bg-slate-50">
                      <td className={td}>
                        <Link href={`/supplier-refunds/${r.id}`} className="font-medium text-slate-900 hover:underline">
                          Refund {r.label}
                        </Link>
                        <span className="ml-2 text-xs text-slate-500">of {r.sourceLabel}</span>
                      </td>
                      <td className={`${td} whitespace-nowrap`}>{formatDate(r.refundDate)}</td>
                      <td className={td}>{r.status === "void" ? <Badge>Void</Badge> : <Badge tone="green">Received</Badge>}</td>
                      <td className={tdRight}>
                        <Amount value={r.amount} className={r.status === "void" ? "text-slate-400 line-through" : ""} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          <Attachments db={db} companyId={companyId} entityType="supplier" entityId={s.id} canWrite={canWrite} />
        </div>
      </div>
    </>
  );
}
