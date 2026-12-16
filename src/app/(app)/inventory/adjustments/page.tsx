import Link from "next/link";
import { inventoryContext } from "@/lib/context";
import { listAdjustments } from "@/lib/inventory";
import { formatDate } from "@/lib/dates";
import { Amount, Badge, btn, Card, EmptyState, PageHeader, td, tdRight, th, thRight } from "@/components/ui";
import { InventoryTabs } from "../subnav";

export const metadata = { title: "Stock adjustments" };

const KIND = { adjustment: "Adjustment", count: "Stock count", opening: "Opening stock" } as const;

export default async function AdjustmentsPage() {
  const { db, companyId, canWrite } = await inventoryContext();
  const rows = await listAdjustments(db, companyId);
  return (
    <>
      <PageHeader
        title="Stock adjustments"
        subtitle="Losses, damage, found stock, count differences and opening stock."
        actions={
          <>
            {canWrite && (
              <>
                <Link href="/inventory/adjustments/new?kind=opening" className={btn.secondary}>
                  Opening stock
                </Link>
                <Link href="/inventory/adjustments/new" className={btn.primary}>
                  New adjustment
                </Link>
              </>
            )}
          </>
        }
      />
      <InventoryTabs current="/inventory/adjustments" />
      <Card className="overflow-x-auto">
        {rows.length === 0 ? (
          <EmptyState title="No adjustments yet" />
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Number</th>
                <th className={th}>Date</th>
                <th className={th}>Kind</th>
                <th className={th}>Location</th>
                <th className={th}>Reason</th>
                <th className={thRight}>Value change</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-neutral-50">
                  <td className={td}>
                    <Link href={`/inventory/adjustments/${r.id}`} className="font-medium text-navy-800 hover:underline">
                      {r.label}
                    </Link>
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(r.adjustmentDate)}</td>
                  <td className={td}>
                    <Badge tone={r.kind === "count" ? "blue" : r.kind === "opening" ? "green" : "slate"}>{KIND[r.kind]}</Badge>
                  </td>
                  <td className={`${td} text-neutral-500`}>{r.locationName}</td>
                  <td className={`${td} text-neutral-500`}>{r.reason}</td>
                  <td className={tdRight}>
                    <Amount value={r.valueChange} />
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
