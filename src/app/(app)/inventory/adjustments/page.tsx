import Link from "next/link";
import { inventoryContext } from "@/lib/context";
import { countAdjustments, listAdjustments } from "@/lib/inventory";
import { formatDate, todayIso } from "@/lib/dates";
import { RowMenu } from "@/components/list-controls";
import { ListCard, ListFooter, listHead, ListTable, ListToolbar, listUrl, menuCell, menuHead, pageOf, readListParams } from "@/components/list-page";
import { Amount, Badge, btn, EmptyState, PageHeader, td, tdRight, th, thRight, rowClickable, rowLink } from "@/components/ui";
import { InventoryTabs } from "../subnav";

export const metadata = { title: "Stock adjustments" };

const KIND = { adjustment: "Adjustment", count: "Stock count", opening: "Opening stock" } as const;

export default async function AdjustmentsPage({ searchParams }: PageProps<"/inventory/adjustments">) {
  const { db, companyId, canWrite } = await inventoryContext();
  const { q, range, requested, from, to } = readListParams(await searchParams, todayIso());
  const opts = { search: q, from, to };
  const total = await countAdjustments(db, companyId, opts);
  const { page, pages, offset, limit } = pageOf(total, requested);
  const rows = total === 0 ? [] : await listAdjustments(db, companyId, { ...opts, limit, offset });
  const filtered = Boolean(q) || range !== "all";
  const url = (p?: number) => listUrl("/inventory/adjustments", { range, q, page: p });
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
      <ListCard
        toolbar={
          <ListToolbar
            action="/inventory/adjustments"
            range={range}
            search={{ placeholder: "Search number or reason", label: "Search adjustments", value: q }}
          />
        }
      >
        {rows.length === 0 ? (
          <EmptyState title={filtered ? "No adjustments match" : "No adjustments yet"} />
        ) : (
          <>
            <ListTable>
              <thead className={listHead}>
                <tr>
                  <th className={th}>Date</th>
                  <th className={th}>Number</th>
                  <th className={th}>Kind</th>
                  <th className={th}>Location</th>
                  <th className={`${th} w-full`}>Reason</th>
                  <th className={thRight}>Value change</th>
                  <th className={menuHead}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <tr key={r.id} className={rowClickable}>
                    <td className={`${td} whitespace-nowrap`}>{formatDate(r.adjustmentDate)}</td>
                    <td className={`${td} whitespace-nowrap`}>
                      <Link href={`/inventory/adjustments/${r.id}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                        {r.label}
                      </Link>
                    </td>
                    <td className={`${td} whitespace-nowrap`}>
                      <Badge tone={r.kind === "count" ? "info" : r.kind === "opening" ? "ok" : "neutral"}>{KIND[r.kind]}</Badge>
                    </td>
                    <td className={`${td} whitespace-nowrap text-slate-500`}>{r.locationName}</td>
                    <td className={`${td} text-slate-500`}>{r.reason}</td>
                    <td className={tdRight}>
                      <Amount value={r.valueChange} />
                    </td>
                    <td className={menuCell}>
                      <RowMenu label={r.label} items={[{ href: `/inventory/adjustments/${r.id}`, label: "View" }]} />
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
