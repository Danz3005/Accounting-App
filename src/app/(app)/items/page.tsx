import Link from "next/link";
import { catalogContext } from "@/lib/context";
import { importedMessage } from "@/lib/imports/fields";
import { listItems } from "@/lib/catalog/items";
import { formatQty } from "@/lib/inventory/moves";
import { formatMoney, money } from "@/lib/money";
import { Badge, btn, Card, EmptyState, ExportLink, input, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Products & Services" };

export default async function ItemsPage({ searchParams }: PageProps<"/items">) {
  const { db, companyId, inventory, canWrite } = await catalogContext();
  const sp = await searchParams;
  const imported = importedMessage("items", sp);
  const q = typeof sp.q === "string" ? sp.q.slice(0, 100) : "";
  const rows = await listItems(db, companyId, { search: q });

  return (
    <>
      <PageHeader
        title="Products & Services"
        subtitle="Things you sell. Pick them on invoices to fill in the description, price, tax and revenue account."
        actions={
          <>
            <ExportLink href={`/export/items${q ? `?q=${encodeURIComponent(q)}` : ""}`} />
            {canWrite && (
              <>
                <Link href="/items/import" className={btn.secondary}>
                  Import CSV
                </Link>
                <Link href="/items/new" className={btn.primary}>
                  New item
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
      <form action="/items" className="mb-4 flex gap-2">
        <input type="search" name="q" defaultValue={q} placeholder="Search name or SKU" aria-label="Search items" className={`${input} w-72`} />
        <button type="submit" className={btn.secondary}>
          Search
        </button>
      </form>
      <Card>
        {rows.length === 0 ? (
          <EmptyState title={q ? "No items match" : "No items yet"}>
            {!q && canWrite && (
              <Link href="/items/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
                Add a product or service
              </Link>
            )}
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Item</th>
                <th className={th}>SKU</th>
                <th className={thRight}>Price</th>
                {inventory && <th className={thRight}>On hand</th>}
                <th className={th}>Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {rows.map((i) => (
                <tr key={i.id} className="hover:bg-neutral-50">
                  <td className={td}>
                    <Link href={`/items/${i.id}`} className="font-medium text-navy-800 hover:underline">
                      {i.name}
                    </Link>
                    {i.description && <div className="text-xs text-neutral-500">{i.description}</div>}
                  </td>
                  <td className={`${td} text-neutral-500`}>{i.sku}</td>
                  <td className={tdRight}>
                    <span className="tabular-nums">{formatMoney(i.salePrice)}</span>
                    <span className="text-xs text-neutral-500"> / {i.unit}</span>
                  </td>
                  {inventory && (
                    <td className={tdRight}>
                      {i.trackStock ? (
                        <span className={`tabular-nums ${i.reorderLevel !== null && money(i.quantityOnHand).lte(i.reorderLevel) ? "font-medium text-amber-700" : ""}`}>
                          {formatQty(i.quantityOnHand)}
                        </span>
                      ) : (
                        <span className="text-xs text-neutral-400">not stocked</span>
                      )}
                    </td>
                  )}
                  <td className={td}>{i.isActive ? <Badge tone="green">Active</Badge> : <Badge>Inactive</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
