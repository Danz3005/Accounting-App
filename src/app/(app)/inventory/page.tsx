import Link from "next/link";
import { inventoryContext } from "@/lib/context";
import { formatQty, inventoryValuation } from "@/lib/inventory";
import { formatMoney, money } from "@/lib/money";
import { Amount, Badge, btn, Card, EmptyState, input, PageHeader, td, tdRight, th, thRight } from "@/components/ui";
import { InventoryTabs } from "./subnav";

export const metadata = { title: "Inventory" };

export default async function InventoryPage({ searchParams }: PageProps<"/inventory">) {
  const { db, companyId, canWrite } = await inventoryContext();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";
  const lowOnly = sp.low === "1";
  const valuation = await inventoryValuation(db, companyId);
  const locations = valuation.locations.filter(
    (l) => l.isActive || valuation.rows.some((r) => !money(r.byLocation[l.id] ?? 0).isZero()),
  );
  const rows = valuation.rows.filter(
    (r) => (!q || r.name.toLowerCase().includes(q) || r.sku?.toLowerCase().includes(q)) && (!lowOnly || r.low),
  );
  const lowCount = valuation.rows.filter((r) => r.low).length;

  return (
    <>
      <PageHeader
        title="Inventory"
        subtitle="Stock on hand per location, at weighted-average cost."
        actions={
          <>
            {canWrite && (
              <>
                <Link href="/inventory/count" className={btn.secondary}>
                  Count stock
                </Link>
                <Link href="/inventory/transfers/new" className={btn.secondary}>
                  Transfer
                </Link>
                <Link href="/inventory/receipts/new" className={btn.primary}>
                  Receive stock
                </Link>
              </>
            )}
          </>
        }
      />
      <InventoryTabs current="/inventory" />

      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-xs text-neutral-500">Stock value</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">{formatMoney(valuation.totalValue)}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-neutral-500">Below reorder level</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">
            {lowCount}{" "}
            {lowCount > 0 && (
              <Link href="/inventory?low=1" className="text-sm font-normal text-neutral-500 underline">
                show
              </Link>
            )}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-neutral-500">Inventory account</p>
          <p className="mt-1 flex items-center gap-2 text-2xl font-semibold tabular-nums">
            {formatMoney(valuation.glBalance)}
            {valuation.reconciled ? (
              <Badge tone="green">Matches stock</Badge>
            ) : (
              <Badge tone="red">Off by {formatMoney(valuation.difference)}</Badge>
            )}
          </p>
        </Card>
      </div>

      <form className="mb-4 flex flex-wrap items-center gap-2">
        <input name="q" defaultValue={q} placeholder="Search name or SKU" className={`${input} max-w-xs`} />
        {lowOnly && <input type="hidden" name="low" value="1" />}
        <button type="submit" className={btn.secondary}>
          Search
        </button>
        {(q || lowOnly) && (
          <Link href="/inventory" className={btn.ghost}>
            Clear
          </Link>
        )}
      </form>

      <Card className="overflow-x-auto">
        {valuation.rows.length === 0 ? (
          <EmptyState title="No stocked items yet">
            {canWrite ? (
              <>
                Create a product in{" "}
                <Link href="/items/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
                  Products &amp; Services
                </Link>{" "}
                with &ldquo;Track stock&rdquo; ticked, then receive stock or record opening stock.
              </>
            ) : (
              <>Products with &ldquo;Track stock&rdquo; ticked appear here once stock is received.</>
            )}
          </EmptyState>
        ) : rows.length === 0 ? (
          <EmptyState title="Nothing matches" />
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Item</th>
                {locations.map((l) => (
                  <th key={l.id} className={thRight}>
                    {l.name}
                  </th>
                ))}
                <th className={thRight}>On hand</th>
                <th className={thRight}>Avg cost</th>
                <th className={thRight}>Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {rows.map((r) => (
                <tr key={r.itemId} className="hover:bg-neutral-50">
                  <td className={td}>
                    <Link href={`/items/${r.itemId}`} className="font-medium text-navy-800 hover:underline">
                      {r.name}
                    </Link>
                    {r.sku && <span className="ml-2 text-xs text-neutral-500">{r.sku}</span>}
                    {r.low && (
                      <span className="ml-2">
                        <Badge tone="amber">Low</Badge>
                      </span>
                    )}
                  </td>
                  {locations.map((l) => (
                    <td key={l.id} className={`${tdRight} tabular-nums text-neutral-600`}>
                      {r.byLocation[l.id] && !money(r.byLocation[l.id]).isZero() ? formatQty(r.byLocation[l.id]) : "–"}
                    </td>
                  ))}
                  <td className={`${tdRight} tabular-nums font-medium`}>
                    {formatQty(r.quantity)} <span className="text-xs font-normal text-neutral-500">{r.unit}</span>
                  </td>
                  <td className={tdRight}>
                    <span className="tabular-nums">{r.averageCost ? formatMoney(r.averageCost) : "—"}</span>
                  </td>
                  <td className={tdRight}>
                    <Amount value={r.value} />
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
