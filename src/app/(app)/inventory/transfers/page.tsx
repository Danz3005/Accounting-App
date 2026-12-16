import Link from "next/link";
import { inventoryContext } from "@/lib/context";
import { countTransfers, listTransfers } from "@/lib/inventory";
import { formatDate, todayIso } from "@/lib/dates";
import { RowMenu } from "@/components/list-controls";
import { ListCard, ListFooter, listHead, ListTable, ListToolbar, listUrl, menuCell, menuHead, pageOf, readListParams } from "@/components/list-page";
import { btn, EmptyState, PageHeader, td, th, rowClickable, rowLink } from "@/components/ui";
import { InventoryTabs } from "../subnav";

export const metadata = { title: "Stock transfers" };

export default async function TransfersPage({ searchParams }: PageProps<"/inventory/transfers">) {
  const { db, companyId, canWrite } = await inventoryContext();
  const { q, range, requested, from, to } = readListParams(await searchParams, todayIso());
  const opts = { search: q, from, to };
  const total = await countTransfers(db, companyId, opts);
  const { page, pages, offset, limit } = pageOf(total, requested);
  const rows = total === 0 ? [] : await listTransfers(db, companyId, { ...opts, limit, offset });
  const filtered = Boolean(q) || range !== "all";
  const url = (p?: number) => listUrl("/inventory/transfers", { range, q, page: p });
  return (
    <>
      <PageHeader
        title="Stock transfers"
        subtitle="Stock moved between your locations."
        actions={
          canWrite && (
            <Link href="/inventory/transfers/new" className={btn.primary}>
              New transfer
            </Link>
          )
        }
      />
      <InventoryTabs current="/inventory/transfers" />
      <ListCard
        toolbar={
          <ListToolbar
            action="/inventory/transfers"
            range={range}
            search={{ placeholder: "Search number or notes", label: "Search transfers", value: q }}
          />
        }
      >
        {rows.length === 0 ? (
          <EmptyState title={filtered ? "No transfers match" : "No transfers yet"} />
        ) : (
          <>
            <ListTable>
              <thead className={listHead}>
                <tr>
                  <th className={th}>Date</th>
                  <th className={th}>Number</th>
                  <th className={th}>From</th>
                  <th className={th}>To</th>
                  <th className={`${th} w-full`}>Notes</th>
                  <th className={menuHead}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <tr key={r.id} className={rowClickable}>
                    <td className={`${td} whitespace-nowrap`}>{formatDate(r.transferDate)}</td>
                    <td className={`${td} whitespace-nowrap`}>
                      <Link href={`/inventory/transfers/${r.id}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                        {r.label}
                      </Link>
                    </td>
                    <td className={`${td} whitespace-nowrap`}>{r.fromName}</td>
                    <td className={`${td} whitespace-nowrap`}>{r.toName}</td>
                    <td className={`${td} text-slate-500`}>{r.notes}</td>
                    <td className={menuCell}>
                      <RowMenu label={r.label} items={[{ href: `/inventory/transfers/${r.id}`, label: "View" }]} />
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
