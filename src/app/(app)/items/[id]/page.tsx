import Link from "next/link";
import { catalogContext } from "@/lib/context";
import { getItem, itemStockByLocation } from "@/lib/catalog/items";
import { averageCost } from "@/lib/inventory/costing";
import { formatQty } from "@/lib/inventory/moves";
import { itemMovements } from "@/lib/inventory/reports";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate } from "@/lib/dates";
import { formatMoney, money } from "@/lib/money";
import { ItemForm } from "@/components/item-form";
import { Amount, Card, EmptyState, PageHeader, td, tdRight, th, thRight, TableScroll, rowClickable, rowLink, ViewOnly } from "@/components/ui";
import { revenueAccountOptions } from "../form-data";
import { taxCodeOptions } from "../../settings/tax-codes/options";

export const metadata = { title: "Item" };

const KIND_LABEL: Record<string, string> = {
  receipt: "Received",
  receipt_void: "Receipt voided",
  sale: "Sold",
  sale_void: "Sale voided",
  adjustment: "Adjusted",
  transfer_out: "Transferred out",
  transfer_in: "Transferred in",
  return: "Returned by customer",
  return_void: "Customer return voided",
  supplier_return: "Returned to supplier",
  supplier_return_void: "Supplier return voided",
};

export default async function ItemPage({ params }: PageProps<"/items/[id]">) {
  const { db, companyId, inventory, canWrite } = await catalogContext();
  const id = parseId((await params).id);
  const item = await orNotFound(getItem(db, companyId, id));
  const showStock = inventory && item.trackStock;
  const [revenueAccounts, taxCodes, byLocation, moves] = await Promise.all([
    revenueAccountOptions(db, companyId),
    taxCodeOptions(db, companyId),
    showStock ? itemStockByLocation(db, companyId, id) : Promise.resolve([]),
    showStock ? itemMovements(db, companyId, id) : Promise.resolve([]),
  ]);
  const avg = averageCost(item.quantityOnHand, item.inventoryValue);
  const hasStock = !money(item.quantityOnHand).isZero();

  return (
    <>
      <PageHeader back={{ href: "/items", label: "Products & Services" }} title={item.name} subtitle={item.sku ?? undefined} />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,42rem)_minmax(0,1fr)]">
        <ViewOnly when={!canWrite}>
          <ItemForm
            itemId={item.id}
            revenueAccounts={revenueAccounts}
            taxCodes={taxCodes}
            inventory={inventory}
            hasStock={hasStock}
            initial={{
              sku: item.sku ?? "",
              name: item.name,
              description: item.description ?? "",
              unit: item.unit,
              salePrice: money(item.salePrice).toFixed(Math.max(2, money(item.salePrice).decimalPlaces())),
              // A rate saved without a tax code stays as its own choice until a code is picked.
              taxRate: !item.taxCodeId && !money(item.taxRate).isZero() ? item.taxRate : "",
              taxCodeId: item.taxCodeId ? String(item.taxCodeId) : money(item.taxRate).isZero() ? "" : "rate",
              revenueAccountId: item.revenueAccountId ? String(item.revenueAccountId) : "",
              trackStock: item.trackStock,
              reorderLevel: item.reorderLevel ? formatQty(item.reorderLevel) : "",
              isActive: item.isActive,
            }}
          />
        </ViewOnly>
        {showStock && (
          <Card className="self-start">
            <h2 className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">Stock</h2>
            <dl className="grid grid-cols-3 gap-4 p-4 text-sm">
              <div>
                <dt className="text-[13px] text-slate-600">On hand</dt>
                <dd className="mt-0.5 text-lg font-semibold tabular-nums">
                  {formatQty(item.quantityOnHand)} <span className="text-sm font-normal text-neutral-500">{item.unit}</span>
                </dd>
              </div>
              <div>
                <dt className="text-[13px] text-slate-600">Average cost</dt>
                <dd className="mt-0.5 text-lg font-semibold tabular-nums">{avg ? formatMoney(avg.toFixed(4)) : "—"}</dd>
              </div>
              <div>
                <dt className="text-[13px] text-slate-600">Value</dt>
                <dd className="mt-0.5 text-lg font-semibold">
                  <Amount value={item.inventoryValue} />
                </dd>
              </div>
            </dl>
            {byLocation.length > 0 && (
              <TableScroll>
                <table className="w-full border-t border-slate-200">
                  <tbody className="divide-y divide-slate-100">
                    {byLocation.map((l) => (
                      <tr key={l.locationId}>
                        <td className={td}>{l.name}</td>
                        <td className={tdRight}>
                          <span className="tabular-nums">{formatQty(l.quantity)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            )}
          </Card>
        )}
      </div>

      {showStock && (
        <Card className="mt-6">
          <h2 className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">Stock movements</h2>
          {moves.length === 0 ? (
            <EmptyState title="No movements yet">
              {canWrite && (
                <Link href="/inventory/receipts/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
                  Receive stock
                </Link>
              )}
            </EmptyState>
          ) : (
            <TableScroll>
              <table className="w-full">
                <thead className="border-b border-slate-200">
                  <tr>
                    <th className={th}>Date</th>
                    <th className={th}>Movement</th>
                    <th className={th}>Document</th>
                    <th className={th}>Location</th>
                    <th className={thRight}>Quantity</th>
                    <th className={thRight}>Value</th>
                    <th className={thRight}>Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {moves.map((m) => (
                    <tr key={m.id} className={rowClickable}>
                      <td className={`${td} whitespace-nowrap`}>{formatDate(m.moveDate)}</td>
                      <td className={td}>{KIND_LABEL[m.kind]}</td>
                      <td className={td}>
                        <Link href={m.doc.href} className={`hover:underline ${rowLink}`}>
                          {m.doc.label}
                        </Link>
                      </td>
                      <td className={`${td} text-slate-500`}>{m.locationName}</td>
                      <td className={tdRight}>
                        <span className={`tabular-nums ${money(m.quantity).lt(0) ? "text-red-700" : "text-emerald-700"}`}>
                          {money(m.quantity).gt(0) ? "+" : ""}
                          {formatQty(m.quantity)}
                        </span>
                      </td>
                      <td className={tdRight}>
                        <Amount value={m.value} blankZero />
                      </td>
                      <td className={tdRight}>
                        <span className="tabular-nums">{formatQty(m.runningQuantity)}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          )}
        </Card>
      )}
    </>
  );
}
