import Link from "next/link";
import { inventoryContext } from "@/lib/context";
import { listSuppliers } from "@/lib/inventory";
import { Badge, btn, Card, EmptyState, PageHeader, td, th } from "@/components/ui";

export const metadata = { title: "Suppliers" };

export default async function SuppliersPage() {
  const { db, companyId } = await inventoryContext();
  const suppliers = await listSuppliers(db, companyId);
  return (
    <>
      <PageHeader
        title="Suppliers"
        subtitle="The businesses you buy stock from."
        actions={
          <Link href="/suppliers/new" className={btn.primary}>
            New supplier
          </Link>
        }
      />
      <Card>
        {suppliers.length === 0 ? (
          <EmptyState title="No suppliers yet">
            <Link href="/suppliers/new" className="font-medium text-slate-900 underline">
              Add your first supplier
            </Link>
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="bg-slate-50">
              <tr>
                <th className={th}>Name</th>
                <th className={th}>Email</th>
                <th className={th}>Phone</th>
                <th className={th}>Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {suppliers.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className={td}>
                    <Link href={`/suppliers/${s.id}`} className="font-medium text-slate-900 hover:underline">
                      {s.name}
                    </Link>
                  </td>
                  <td className={`${td} text-slate-500`}>{s.email}</td>
                  <td className={`${td} text-slate-500`}>{s.phone}</td>
                  <td className={td}>{s.isActive ? <Badge tone="green">Active</Badge> : <Badge>Inactive</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
