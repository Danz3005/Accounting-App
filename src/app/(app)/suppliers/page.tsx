import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { importedMessage } from "@/lib/imports/fields";
import { todayIso } from "@/lib/dates";
import { listBills, listSuppliers } from "@/lib/purchasing";
import { money } from "@/lib/money";
import { Amount, Badge, btn, Card, EmptyState, ExportLink, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Suppliers" };

export default async function SuppliersPage({ searchParams }: PageProps<"/suppliers">) {
  const { db, companyId, company, multiCurrency, canWrite } = await ledgerContext();
  const imported = importedMessage("suppliers", await searchParams);
  const [suppliers, unpaid] = await Promise.all([
    listSuppliers(db, companyId),
    listBills(db, companyId, { filter: "unpaid", today: todayIso(), limit: 100_000 }),
  ]);
  const owed = new Map<number, ReturnType<typeof money>>();
  for (const b of unpaid) owed.set(b.supplierId, (owed.get(b.supplierId) ?? money(0)).plus(b.balance));
  return (
    <>
      <PageHeader
        title="Suppliers"
        subtitle="The businesses you buy from."
        actions={
          <>
            <ExportLink href="/export/suppliers" />
            {canWrite && (
              <>
                <Link href="/suppliers/import" className={btn.secondary}>
                  Import CSV
                </Link>
                <Link href="/suppliers/new" className={btn.primary}>
                  New supplier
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
        {suppliers.length === 0 ? (
          <EmptyState title="No suppliers yet">
            {canWrite && (
              <Link href="/suppliers/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
                Add your first supplier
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
                <th className={th}>Terms</th>
                {multiCurrency && <th className={th}>Currency</th>}
                <th className={th}>Status</th>
                <th className={thRight}>You owe</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {suppliers.map((s) => (
                <tr key={s.id} className="hover:bg-neutral-50">
                  <td className={td}>
                    <Link href={`/suppliers/${s.id}`} className="font-medium text-navy-800 hover:underline">
                      {s.name}
                    </Link>
                  </td>
                  <td className={`${td} text-neutral-500`}>{s.email}</td>
                  <td className={`${td} text-neutral-500`}>{s.phone}</td>
                  <td className={`${td} text-neutral-500`}>{s.paymentTermsDays === 0 ? "On receipt" : `Net ${s.paymentTermsDays}`}</td>
                  {multiCurrency && <td className={td}>{s.currency ?? company.baseCurrency}</td>}
                  <td className={td}>{s.isActive ? <Badge tone="green">Active</Badge> : <Badge>Inactive</Badge>}</td>
                  <td className={tdRight}>
                    <Amount value={(owed.get(s.id) ?? money(0)).toFixed(4)} currency={s.currency} blankZero />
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
