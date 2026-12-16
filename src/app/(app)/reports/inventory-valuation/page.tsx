import Link from "next/link";
import { inventoryContext } from "@/lib/context";
import { formatQty, getInventorySettings, inventoryValuation } from "@/lib/inventory";
import { formatDate, isIsoDate, todayIso } from "@/lib/dates";
import { formatMoney, money } from "@/lib/money";
import { FilterForm } from "@/components/filter-form";
import { Amount, Badge, Card, EmptyState, ExportLink, input, label, PageHeader, td, tdRight, th, thRight, rowClickable, rowLink, BoxTitle } from "@/components/ui";

export const metadata = { title: "Inventory valuation" };

export default async function InventoryValuationPage({ searchParams }: PageProps<"/reports/inventory-valuation">) {
  const { db, company, companyId } = await inventoryContext();
  const sp = await searchParams;
  const asOf = typeof sp.asOf === "string" && isIsoDate(sp.asOf) ? sp.asOf : todayIso();
  const [v, settings] = await Promise.all([inventoryValuation(db, companyId, { asOf }), getInventorySettings(db, companyId)]);
  const rows = v.rows.filter((r) => !money(r.quantity).isZero() || !money(r.value).isZero());
  const locations = v.locations.filter((l) => rows.some((r) => !money(r.byLocation[l.id] ?? 0).isZero()));

  return (
    <>
      <PageHeader
        title="Inventory valuation"
        subtitle={`${company.name} · as of ${formatDate(asOf)} · ${company.baseCurrency}`}
        actions={
          <>
            {v.reconciled ? (
              <Badge tone="ok">Reconciled to the ledger</Badge>
            ) : (
              <Badge tone="critical">Does not match the ledger</Badge>
            )}
            <ExportLink href={`/export/inventory-valuation?asOf=${asOf}`} />
          </>
        }
      />
      <FilterForm stretch action="/reports/inventory-valuation">
        <div>
          <label className={label} htmlFor="asOf">As of</label>
          <input id="asOf" name="asOf" type="date" defaultValue={asOf} className={input} />
        </div>
      </FilterForm>

      <BoxTitle count={rows.length}>By item</BoxTitle>
      <Card className="mb-6 overflow-x-auto">
        {rows.length === 0 ? (
          <EmptyState title="No stock on hand at this date" />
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
                <th className={thRight}>Quantity</th>
                <th className={thRight}>Avg cost</th>
                <th className={thRight}>Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {rows.map((r) => (
                <tr key={r.itemId} className={rowClickable}>
                  <td className={td}>
                    <Link href={`/items/${r.itemId}`} className={`hover:underline ${rowLink}`}>
                      {r.name}
                    </Link>
                    {r.sku && <span className="ml-2 text-xs text-neutral-500">{r.sku}</span>}
                  </td>
                  {locations.map((l) => (
                    <td key={l.id} className={`${tdRight} tabular-nums text-neutral-600`}>
                      {r.byLocation[l.id] && !money(r.byLocation[l.id]).isZero() ? formatQty(r.byLocation[l.id]) : "–"}
                    </td>
                  ))}
                  <td className={`${tdRight} tabular-nums`}>
                    {formatQty(r.quantity)} <span className="text-xs text-neutral-500">{r.unit}</span>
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
            <tfoot className="border-t border-neutral-200">
              <tr>
                <td colSpan={locations.length + 3} className={`${tdRight} font-semibold`}>
                  Total stock value
                </td>
                <td className={`${tdRight} font-semibold`}>
                  <Amount value={v.totalValue} />
                </td>
              </tr>
            </tfoot>
          </table>
        )}
      </Card>

      <Card className="max-w-md p-4">
        <h2 className="mb-3 text-sm font-semibold">Reconciliation</h2>
        <dl className="space-y-1 text-sm">
          <div className="flex justify-between">
            <dt className="text-neutral-500">Stock value (from stock records)</dt>
            <dd className="tabular-nums">{formatMoney(v.totalValue)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-neutral-500">
              {settings.inventoryAccountId ? (
                <Link href={`/accounts/${settings.inventoryAccountId}?to=${asOf}`} className="underline">
                  Inventory account balance
                </Link>
              ) : (
                "Inventory account balance"
              )}
            </dt>
            <dd className="tabular-nums">{formatMoney(v.glBalance)}</dd>
          </div>
          <div className="flex justify-between border-t border-neutral-200 pt-2 font-semibold">
            <dt>Difference</dt>
            <dd className={`tabular-nums ${v.reconciled ? "" : "text-red-700"}`}>{formatMoney(v.difference)}</dd>
          </div>
        </dl>
        {!v.reconciled && (
          <p className="mt-3 text-xs text-neutral-500">
            A difference usually means the inventory account held a balance before inventory was turned on. Record that
            stock with an opening stock adjustment.
          </p>
        )}
      </Card>
    </>
  );
}
