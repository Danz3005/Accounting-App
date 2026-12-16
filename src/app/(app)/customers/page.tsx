import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { importedMessage } from "@/lib/imports/fields";
import { listCustomers, listInvoices } from "@/lib/invoicing";
import { todayIso } from "@/lib/dates";
import { money } from "@/lib/money";
import { Amount, Badge, btn, Card, EmptyState, ExportLink, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Customers" };

export default async function CustomersPage({ searchParams }: PageProps<"/customers">) {
  const { db, companyId, company, multiCurrency, canWrite } = await ledgerContext();
  const imported = importedMessage("customers", await searchParams);
  const [customers, unpaid] = await Promise.all([
    listCustomers(db, companyId),
    listInvoices(db, companyId, { filter: "unpaid", today: todayIso(), limit: 100_000 }),
  ]);
  // What is still owed on issued invoices, in the customer's currency (unused credit is on the customer's page).
  const owed = new Map<number, ReturnType<typeof money>>();
  for (const i of unpaid) owed.set(i.customerId, (owed.get(i.customerId) ?? money(0)).plus(i.balance));
  return (
    <>
      <PageHeader
        title="Customers"
        subtitle="The people and businesses you invoice."
        actions={
          <>
            <ExportLink href="/export/customers" />
            {canWrite && (
              <>
                <Link href="/customers/import" className={btn.secondary}>
                  Import CSV
                </Link>
                <Link href="/customers/new" className={btn.primary}>
                  New customer
                </Link>
              </>
            )}
          </>
        }
      />
      {imported && (
        <p role="status" className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {imported}
        </p>
      )}
      <Card>
        {customers.length === 0 ? (
          <EmptyState title="No customers yet">
            {canWrite && (
              <Link href="/customers/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
                Add your first customer
              </Link>
            )}
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Name</th>
                <th className={th}>Email</th>
                <th className={th}>Phone</th>
                {multiCurrency && <th className={th}>Currency</th>}
                <th className={th}>Status</th>
                <th className={thRight}>Owes you</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {customers.map((c) => (
                <tr key={c.id} className="hover:bg-neutral-50">
                  <td className={td}>
                    <Link href={`/customers/${c.id}`} className="font-medium text-navy-800 hover:underline">
                      {c.name}
                    </Link>
                  </td>
                  <td className={`${td} text-neutral-500`}>{c.email}</td>
                  <td className={`${td} text-neutral-500`}>{c.phone}</td>
                  {multiCurrency && <td className={td}>{c.currency ?? company.baseCurrency}</td>}
                  <td className={td}>{c.isActive ? <Badge tone="green">Active</Badge> : <Badge>Inactive</Badge>}</td>
                  <td className={tdRight}>
                    <Amount value={(owed.get(c.id) ?? money(0)).toFixed(4)} currency={c.currency} blankZero />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
