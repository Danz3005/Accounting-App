import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { AGING_BUCKET_LABELS, AGING_BUCKETS, agedReceivables, getCustomer, listInvoices } from "@/lib/invoicing";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso } from "@/lib/dates";
import { formatMoney, sum } from "@/lib/money";
import { CustomerForm } from "@/components/customer-form";
import { Amount, btn, Card, EmptyState, InvoiceStatusBadge, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Customer" };

export default async function CustomerPage({ params }: PageProps<"/customers/[id]">) {
  const { db, companyId } = await ledgerContext();
  const id = parseId((await params).id);
  const c = await orNotFound(getCustomer(db, companyId, id));
  const today = todayIso();
  const [invoices, aging] = await Promise.all([
    listInvoices(db, companyId, { customerId: id, today }),
    agedReceivables(db, companyId, { asOf: today, customerId: id }),
  ]);
  const owed = aging.customers[0];
  const openBalance = sum(invoices.map((i) => i.balance));

  return (
    <>
      <PageHeader
        back={{ href: "/customers", label: "Customers" }}
        title={c.name}
        subtitle={`Open balance ${formatMoney(openBalance)}`}
        actions={
          <>
            {openBalance.gt(0) && (
              <Link href={`/payments/new?customer=${c.id}`} className={btn.secondary}>
                Record payment
              </Link>
            )}
            {c.isActive && (
              <Link href={`/invoices/new?customer=${c.id}`} className={btn.primary}>
                New invoice
              </Link>
            )}
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,36rem)_1fr]">
        <CustomerForm
          customerId={c.id}
          initial={{
            name: c.name,
            email: c.email ?? "",
            phone: c.phone ?? "",
            address: c.address ?? "",
            taxId: c.taxId ?? "",
            isActive: c.isActive,
          }}
        />
        <div className="flex flex-col gap-6">
        {owed && (
          <Card>
            <h2 className="flex items-center justify-between border-b border-slate-200 px-4 py-3 text-sm font-semibold">
              Owed by age
              <Link href="/reports/aged-receivables" className="text-xs font-normal text-slate-500 hover:underline">
                Aged receivables →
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
          <h2 className="border-b border-slate-200 px-4 py-3 text-sm font-semibold">Invoices</h2>
          {invoices.length === 0 ? (
            <EmptyState title="No invoices for this customer yet" />
          ) : (
            <table className="w-full">
              <thead className="bg-slate-50">
                <tr>
                  <th className={th}>Invoice</th>
                  <th className={th}>Date</th>
                  <th className={th}>Status</th>
                  <th className={thRight}>Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invoices.map((i) => (
                  <tr key={i.id} className="hover:bg-slate-50">
                    <td className={td}>
                      <Link href={`/invoices/${i.id}`} className="font-medium text-slate-900 hover:underline">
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
          )}
        </Card>
        </div>
      </div>
    </>
  );
}
