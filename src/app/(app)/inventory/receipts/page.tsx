import Link from "next/link";
import { inventoryContext } from "@/lib/context";
import { countReceipts, listReceipts } from "@/lib/inventory";
import { formatDate, todayIso } from "@/lib/dates";
import { RowMenu } from "@/components/list-controls";
import {
  ContactCell,
  ListCard,
  ListFooter,
  listHead,
  ListTable,
  ListToolbar,
  listUrl,
  menuCell,
  menuHead,
  pageOf,
  readListParams,
} from "@/components/list-page";
import { Amount, btn, EmptyState, PageHeader, ReceiptStatusBadge, td, tdRight, th, thRight, rowClickable, rowLink } from "@/components/ui";
import { InventoryTabs } from "../subnav";

export const metadata = { title: "Stock receipts" };

export default async function ReceiptsPage({ searchParams }: PageProps<"/inventory/receipts">) {
  const { db, companyId, canWrite } = await inventoryContext();
  const { q, range, requested, from, to } = readListParams(await searchParams, todayIso());
  const opts = { search: q, from, to };
  const total = await countReceipts(db, companyId, opts);
  const { page, pages, offset, limit } = pageOf(total, requested);
  const receipts = total === 0 ? [] : await listReceipts(db, companyId, { ...opts, limit, offset });
  const filtered = Boolean(q) || range !== "all";
  const url = (p?: number) => listUrl("/inventory/receipts", { range, q, page: p });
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
      <ListCard
        toolbar={
          <ListToolbar
            action="/inventory/receipts"
            range={range}
            search={{ placeholder: "Search number, supplier, reference", label: "Search receipts", value: q }}
          />
        }
      >
        {receipts.length === 0 ? (
          <EmptyState title={filtered ? "No receipts match" : "No receipts yet"}>
            {!filtered && canWrite && (
              <Link href="/inventory/receipts/new" className="font-medium text-slate-900 underline">
                Receive your first delivery
              </Link>
            )}
          </EmptyState>
        ) : (
          <>
            <ListTable>
              <thead className={listHead}>
                <tr>
                  <th className={th}>Date</th>
                  <th className={th}>Number</th>
                  <th className={`${th} w-full`}>Contact</th>
                  <th className={th}>Location</th>
                  <th className={th}>Reference</th>
                  <th className={th}>Status</th>
                  <th className={thRight}>Total</th>
                  <th className={menuHead}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {receipts.map((r) => (
                  <tr key={r.id} className={rowClickable}>
                    <td className={`${td} whitespace-nowrap`}>{formatDate(r.receiptDate)}</td>
                    <td className={`${td} whitespace-nowrap`}>
                      <Link href={`/inventory/receipts/${r.id}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                        {r.receiptNumber ? r.label : "Draft"}
                      </Link>
                    </td>
                    <td className={td}>
                      <ContactCell name={r.supplierName} />
                    </td>
                    <td className={`${td} whitespace-nowrap text-slate-500`}>{r.locationName}</td>
                    <td className={`${td} text-slate-500`}>{r.reference}</td>
                    <td className={td}>
                      <ReceiptStatusBadge status={r.status} />
                    </td>
                    <td className={tdRight}>
                      <Amount currency={r.currency} value={r.total} className={r.status === "void" ? "text-slate-400 line-through" : ""} />
                    </td>
                    <td className={menuCell}>
                      <RowMenu
                        label={r.receiptNumber ? r.label : "draft receipt"}
                        items={[
                          { href: `/inventory/receipts/${r.id}`, label: "View" },
                          ...(r.status === "draft" && canWrite ? [{ href: `/inventory/receipts/${r.id}/edit`, label: "Edit draft" }] : []),
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
            <ListFooter total={total} page={page} pages={pages} shown={receipts.length} href={url} />
          </>
        )}
      </ListCard>
    </>
  );
}
