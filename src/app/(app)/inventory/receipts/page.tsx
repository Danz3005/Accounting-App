import Link from "next/link";
import { inventoryContext } from "@/lib/context";
import { listReceipts } from "@/lib/inventory";
import { formatDate } from "@/lib/dates";
import { Amount, btn, Card, EmptyState, PageHeader, ReceiptStatusBadge, td, tdRight, th, thRight } from "@/components/ui";
import { InventoryTabs } from "../subnav";

export const metadata = { title: "Stock receipts" };

export default async function ReceiptsPage() {
  const { db, companyId, canWrite } = await inventoryContext();
  const receipts = await listReceipts(db, companyId);
  return (
    <>
      <PageHeader
        title="Stock receipts"
        subtitle="Stock received from suppliers."
        actions={
          canWrite && (
            <Link href="/inventory/receipts/new" className={btn.primary}>
              Receive stock
            </Link>
          )
        }
      />
      <InventoryTabs current="/inventory/receipts" />
      <Card className="overflow-x-auto">
        {receipts.length === 0 ? (
          <EmptyState title="No receipts yet">
            {canWrite && (
              <Link href="/inventory/receipts/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
                Receive your first delivery
              </Link>
            )}
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Number</th>
                <th className={th}>Date</th>
                <th className={th}>Supplier</th>
                <th className={th}>Location</th>
                <th className={th}>Reference</th>
                <th className={th}>Status</th>
                <th className={thRight}>Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {receipts.map((r) => (
                <tr key={r.id} className="hover:bg-neutral-50">
                  <td className={td}>
                    <Link href={`/inventory/receipts/${r.id}`} className="font-medium text-navy-800 hover:underline">
                      {r.receiptNumber ? r.label : "Draft"}
                    </Link>
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(r.receiptDate)}</td>
                  <td className={td}>{r.supplierName}</td>
                  <td className={`${td} text-neutral-500`}>{r.locationName}</td>
                  <td className={`${td} text-neutral-500`}>{r.reference}</td>
                  <td className={td}>
                    <ReceiptStatusBadge status={r.status} />
                  </td>
                  <td className={tdRight}>
                    <Amount currency={r.currency} value={r.total} />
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
