import Link from "next/link";
import { inventoryContext } from "@/lib/context";
import { listTransfers } from "@/lib/inventory";
import { formatDate } from "@/lib/dates";
import { btn, Card, EmptyState, PageHeader, td, th } from "@/components/ui";
import { InventoryTabs } from "../subnav";

export const metadata = { title: "Stock transfers" };

export default async function TransfersPage() {
  const { db, companyId, canWrite } = await inventoryContext();
  const rows = await listTransfers(db, companyId);
  return (
    <>
      <PageHeader
        title="Stock transfers"
        subtitle="Stock moved between your locations."
        actions={
          canWrite && (
            <Link href="/inventory/transfers/new" className={btn.primary}>
              New transfer
            </Link>
          )
        }
      />
      <InventoryTabs current="/inventory/transfers" />
      <Card className="overflow-x-auto">
        {rows.length === 0 ? (
          <EmptyState title="No transfers yet" />
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Number</th>
                <th className={th}>Date</th>
                <th className={th}>From</th>
                <th className={th}>To</th>
                <th className={th}>Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-neutral-50">
                  <td className={td}>
                    <Link href={`/inventory/transfers/${r.id}`} className="font-medium text-navy-800 hover:underline">
                      {r.label}
                    </Link>
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(r.transferDate)}</td>
                  <td className={td}>{r.fromName}</td>
                  <td className={td}>{r.toName}</td>
                  <td className={`${td} text-neutral-500`}>{r.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
