import Form from "next/form";
import Link from "next/link";
import { inventoryContext } from "@/lib/context";
import { formatQty, inventoryValuation } from "@/lib/inventory";
import { formatMoney, money } from "@/lib/money";
import { todayIso } from "@/lib/dates";
import { trend, trendDate } from "@/lib/trend";
import { CheckIcon, WarningIcon } from "@/components/icons";
import { Stat, StatPill, StatStrip, TrendNote, TrendPill } from "@/components/stats";
import { Amount, Badge, btn, Card, EmptyState, PageHeader, SettingsGear, td, tdRight, th, thRight, SearchBox, rowClickable, rowLink, BoxTitle, listTitle } from "@/components/ui";
import { InventoryTabs } from "./subnav";

export const metadata = { title: "Inventory" };

export default async function InventoryPage({ searchParams }: PageProps<"/inventory">) {
  const { db, companyId, canWrite } = await inventoryContext();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";
  const lowOnly = sp.low === "1";
  const [valuation, earlier] = await Promise.all([
    inventoryValuation(db, companyId),
    inventoryValuation(db, companyId, { asOf: trendDate(todayIso()) }),
  ]);
  const valueTrend = trend(valuation.totalValue, earlier.totalValue);
  const accountTrend = trend(valuation.glBalance, earlier.glBalance);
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
        titleAside={<SettingsGear href="/inventory/settings" label="Inventory settings" />}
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

      <StatStrip>
        <Stat
          title="Stock value"
          subtitle={`${valuation.rows.length} stocked item${valuation.rows.length === 1 ? "" : "s"}, at average cost`}
          value={formatMoney(valuation.totalValue)}
          pill={<TrendPill trend={valueTrend} />}
          note={<TrendNote trend={valueTrend} />}
        />
        <Stat
          title="Below reorder level"
          subtitle="Items to restock"
          value={lowCount}
          note={
            lowCount > 0 ? (
              <Link href="/inventory?low=1" className="font-medium text-slate-700 underline hover:text-slate-900">
                Show them
              </Link>
            ) : (
              "Everything is above its reorder level"
            )
          }
        />
        <Stat
          title="Inventory account"
          subtitle="Balance in the ledger"
          value={formatMoney(valuation.glBalance)}
          pill={
            valuation.reconciled ? (
              <StatPill icon={<CheckIcon size={12} />}>Matches stock</StatPill>
            ) : (
              <StatPill icon={<WarningIcon size={12} />}>Off by {formatMoney(valuation.difference)}</StatPill>
            )
          }
          note={<TrendNote trend={accountTrend} />}
        />
      </StatStrip>

      <Form action="/inventory" className="mb-4 flex flex-wrap items-center justify-end gap-2">
        {lowOnly && <input type="hidden" name="low" value="1" />}
        <SearchBox placeholder="Search name or SKU" label="Search stock" defaultValue={q} />
        {(q || lowOnly) && (
          <Link href="/inventory" className={btn.ghost}>
            Clear
          </Link>
        )}
      </Form>

      <BoxTitle count={rows.length}>{listTitle("All stocked items", lowOnly ? "Below reorder level" : null, q)}</BoxTitle>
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
            <thead className="border-b border-slate-200">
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
                <tr key={r.itemId} className={rowClickable}>
                  <td className={td}>
                    <Link href={`/items/${r.itemId}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                      {r.name}
                    </Link>
                    {r.sku && <span className="ml-2 text-xs text-neutral-500">{r.sku}</span>}
                    {r.low && (
                      <span className="ml-2">
                        <Badge tone="warning">Low</Badge>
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
