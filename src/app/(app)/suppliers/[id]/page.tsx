import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { formatDate, todayIso } from "@/lib/dates";
import { AGING_BUCKET_LABELS, AGING_BUCKETS } from "@/lib/invoicing/aging";
import { PAYMENT_METHOD_LABELS } from "@/lib/invoicing/payments";
import { orNotFound, parseId } from "@/lib/load";
import { formatMoney, sum } from "@/lib/money";
import { agedPayables, getSupplier, listBills, listSupplierPayments, supplierHasDocuments } from "@/lib/purchasing";
import { SupplierForm } from "@/components/supplier-form";
import { Amount, Badge, BillStatusBadge, btn, Card, EmptyState, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Supplier" };

export default async function SupplierPage({ params }: PageProps<"/suppliers/[id]">) {
  const { db, companyId, company, foreignCurrencies } = await ledgerContext();
  const id = parseId((await params).id);
  const s = await orNotFound(getSupplier(db, companyId, id));
  const today = todayIso();
  // Everything on this page is in the supplier's own currency.
  const code = s.currency ? `${s.currency} ` : "";
  const [hasDocuments, bills, payments, aging] = await Promise.all([
    supplierHasDocuments(db, companyId, id),
    listBills(db, companyId, { supplierId: id, today }),
    listSupplierPayments(db, companyId, { supplierId: id, limit: 20 }),
    agedPayables(db, companyId, { asOf: today, supplierId: id }),
  ]);
  const owed = aging.suppliers[0];
  const openBalance = sum(bills.map((b) => b.balance));

  return (
    <>
      <PageHeader
        back={{ href: "/suppliers", label: "Suppliers" }}
        title={s.name}
        subtitle={`You owe ${code}${formatMoney(openBalance)}`}
        actions={
          <>
            {openBalance.gt(0) && (
              <Link href={`/supplier-payments/new?supplier=${s.id}`} className={btn.secondary}>
                Pay supplier
              </Link>
            )}
            {s.isActive && (
              <Link href={`/bills/new?supplier=${s.id}`} className={btn.primary}>
                New bill
              </Link>
            )}
          </>
        }
      />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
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
        </div>
      </div>
    </>
  );
}
