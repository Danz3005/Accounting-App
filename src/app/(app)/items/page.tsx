import Link from "next/link";
import { catalogContext } from "@/lib/context";
import { importedMessage } from "@/lib/imports/fields";
import { listItems } from "@/lib/catalog/items";
import { formatQty } from "@/lib/inventory/moves";
import { formatMoney, money } from "@/lib/money";
import { RowMenu } from "@/components/list-controls";
import { ListCard, ListFooter, listHead, ListTable, ListToolbar, listUrl, menuCell, menuHead, slicePage } from "@/components/list-page";
import { Badge, btn, EmptyState, ExportLink, Notice, PageHeader, td, tdRight, th, thRight, rowClickable, rowLink } from "@/components/ui";

export const metadata = { title: "Products & Services" };

export default async function ItemsPage({ searchParams }: PageProps<"/items">) {
  const { db, companyId, inventory, canWrite } = await catalogContext();
  const sp = await searchParams;
  const imported = importedMessage("items", sp);
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const all = await listItems(db, companyId, { search: q });
  const { rows, total, page, pages } = slicePage(all, Math.max(1, Math.floor(Number(sp.page)) || 1));
  const url = (p?: number) => listUrl("/items", { q, page: p });

  return (
    <>
      <PageHeader
        title="Products & Services"
        subtitle="Things you sell. Pick them on invoices to fill in the description, price, tax and revenue account."
        actions={
          <>
            <ExportLink href={url().replace("/items", "/export/items")} />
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
      {imported && <Notice className="mb-5">{imported}</Notice>}
      <ListCard toolbar={<ListToolbar action="/items" search={{ placeholder: "Search name or SKU", label: "Search items", value: q }} />}>
        {rows.length === 0 ? (
          <EmptyState title={q ? "No items match" : "No items yet"}>
            {!q && canWrite && (
              <Link href="/items/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
                Add a product or service
              </Link>
            )}
          </EmptyState>
        ) : (
          <>
            <ListTable>
              <thead className={listHead}>
                <tr>
                  <th className={`${th} w-full`}>Item</th>
                  <th className={th}>SKU</th>
                  <th className={thRight}>Price</th>
                  {inventory && <th className={thRight}>On hand</th>}
                  <th className={th}>Status</th>
                  <th className={menuHead}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((i) => (
                  <tr key={i.id} className={rowClickable}>
                    <td className={td}>
                      <Link href={`/items/${i.id}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                        {i.name}
                      </Link>
                      {i.description && <div className="text-xs text-slate-500">{i.description}</div>}
                    </td>
                    <td className={`${td} whitespace-nowrap text-slate-500`}>{i.sku}</td>
                    <td className={tdRight}>
                      <span className="tabular-nums">{formatMoney(i.salePrice)}</span>
                      <span className="text-xs text-slate-500"> / {i.unit}</span>
                    </td>
                    {inventory && (
                      <td className={tdRight}>
                        {i.trackStock ? (
                          <span className={`tabular-nums ${i.reorderLevel !== null && money(i.quantityOnHand).lte(i.reorderLevel) ? "font-medium text-amber-700" : ""}`}>
                            {formatQty(i.quantityOnHand)}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400">not stocked</span>
                        )}
                      </td>
                    )}
                    <td className={td}>{i.isActive ? <Badge tone="ok">Active</Badge> : <Badge>Inactive</Badge>}</td>
                    <td className={menuCell}>
                      <RowMenu
                        label={i.name}
                        items={[{ href: `/items/${i.id}`, label: canWrite ? "View and edit" : "View" }]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
            <ListFooter total={total} page={page} pages={pages} shown={rows.length} href={url} />
          </>
        )}
      </ListCard>
    </>
  );
}
