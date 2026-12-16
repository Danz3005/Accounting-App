import Link from "next/link";
import { inventoryContext } from "@/lib/context";
import { formatQty, getTransfer } from "@/lib/inventory";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate } from "@/lib/dates";
import { Card, PageHeader, td, tdRight, th, thRight, rowClickable, rowLink, BoxTitle } from "@/components/ui";

export const metadata = { title: "Stock transfer" };

export default async function TransferPage({ params }: PageProps<"/inventory/transfers/[id]">) {
  const { db, companyId } = await inventoryContext();
  const id = parseId((await params).id);
  const t = await orNotFound(getTransfer(db, companyId, id));
  return (
    <>
      <PageHeader
        back={{ href: "/inventory/transfers", label: "Stock transfers" }}
        title={`Transfer ${t.label}`}
        subtitle={`${t.fromName} → ${t.toName} · ${formatDate(t.transferDate)}`}
      />
      <div className="mb-4 rounded-md border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-700">
        Transfers move quantity only, so nothing was posted to the ledger.
        {t.notes && <span className="block pt-1 text-neutral-500">{t.notes}</span>}
      </div>
      <BoxTitle>Items</BoxTitle>
      <Card className="overflow-x-auto">
        <table className="w-full">
          <thead className="border-b border-slate-200">
            <tr>
              <th className={th}>Item</th>
              <th className={thRight}>Quantity</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {t.lines.map((l) => (
              <tr key={l.id} className={rowClickable}>
                <td className={td}>
                  <Link href={`/items/${l.itemId}`} className={`hover:underline ${rowLink}`}>
                    {l.itemName}
                  </Link>
                  {l.sku && <span className="ml-2 text-xs text-neutral-500">{l.sku}</span>}
                </td>
                <td className={`${tdRight} tabular-nums`}>
                  {formatQty(l.quantity)} <span className="text-xs text-neutral-500">{l.unit}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
