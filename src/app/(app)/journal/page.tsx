import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import type { EntryStatus } from "@/db/schema";
import { countEntries, listEntries } from "@/lib/ledger";
import { formatDate, todayIso } from "@/lib/dates";
import { importedMessage } from "@/lib/imports/fields";
import { RowMenu } from "@/components/list-controls";
import { ListCard, ListFooter, listHead, ListTable, ListToolbar, listUrl, menuCell, menuHead, pageOf, readListParams, listCurrency } from "@/components/list-page";
import { Amount, btn, EmptyState, ExportLink, Notice, PageHeader, StatusBadge, td, tdRight, th, thRight, rowClickable, rowLink } from "@/components/ui";

export const metadata = { title: "Journal" };

const FILTERS = [
  { key: "all", label: "All" },
  { key: "posted", label: "Posted" },
  { key: "draft", label: "Drafts" },
] as const;

export default async function JournalPage({ searchParams }: PageProps<"/journal">) {
  const { db, companyId, company, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const { q, range, requested, from, to } = readListParams(sp, todayIso());
  const status: EntryStatus | undefined = sp.status === "draft" || sp.status === "posted" ? sp.status : undefined;
  const imported = importedMessage("journal", sp);
  const opts = { status, search: q, from, to };
  const total = await countEntries(db, companyId, opts);
  const { page, pages, offset, limit } = pageOf(total, requested);
  const entries = total === 0 ? [] : await listEntries(db, companyId, { ...opts, limit, offset });
  const filtered = Boolean(q) || Boolean(status) || range !== "all";
  const url = (o: { status?: string; page?: number }) =>
    listUrl("/journal", { status: o.status ?? status, range, q, page: o.page });

  return (
    <>
      <PageHeader
        title="Journal"
        subtitle="Every transaction, as balanced debits and credits."
        actions={
          <>
            <ExportLink href="/export/journal" />
            {canWrite && (
              <>
                <Link href="/journal/import" className={btn.secondary}>
                  Import CSV
                </Link>
                <Link href="/journal/new" className={btn.primary}>
                  New journal entry
                </Link>
              </>
            )}
          </>
        }
      />
      {imported && <Notice className="mb-5">{imported}</Notice>}
      <ListCard
        toolbar={
          <ListToolbar
            action="/journal"
            chips={FILTERS.map((f) => ({ label: f.label, href: url({ status: f.key }), active: (status ?? "all") === f.key }))}
            chipsLabel="Entry status"
            keep={{ status }}
            range={range}
            search={{ placeholder: "Search #, description, reference", label: "Search journal entries", value: q }}
          />
        }
      >
        {entries.length === 0 ? (
          <EmptyState title={filtered ? "No entries match" : "No entries here yet"} />
        ) : (
          <>
            <ListTable>
              <thead className={listHead}>
                <tr>
                  <th className={th}>Date</th>
                  <th className={th}>#</th>
                  <th className={`${th} w-full`}>Description</th>
                  <th className={th}>Reference</th>
                  <th className={th}>Status</th>
                  <th className={thRight}>Debits</th>
                  <th className={thRight}>Credits</th>
                  <th className={menuHead}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {entries.map((e) => (
                  <tr key={e.id} className={rowClickable}>
                    <td className={`${td} whitespace-nowrap`}>{formatDate(e.entryDate)}</td>
                    <td className={`${td} tabular-nums text-slate-500`}>{e.entryNumber ?? "—"}</td>
                    <td className={td}>
                      <Link href={`/journal/${e.id}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                        {e.description}
                      </Link>
                      {e.reversalOfId && <span className="ml-2 text-xs text-slate-500">(reversal)</span>}
                    </td>
                    <td className={`${td} text-slate-500`}>{e.reference}</td>
                    <td className={td}>
                      <StatusBadge status={e.status} reversed={e.isReversed} />
                    </td>
                    <td className={tdRight}>
                      <Amount currency={listCurrency(null, company.baseCurrency)} value={e.totalDebit} />
                    </td>
                    <td className={tdRight}>
                      <Amount currency={listCurrency(null, company.baseCurrency)} value={e.totalCredit} />
                    </td>
                    <td className={menuCell}>
                      <RowMenu
                        label={e.entryNumber ? `entry ${e.entryNumber}` : "draft entry"}
                        items={[
                          { href: `/journal/${e.id}`, label: "View" },
                          ...(e.status === "draft" && canWrite ? [{ href: `/journal/${e.id}/edit`, label: "Edit draft" }] : []),
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
            <ListFooter total={total} page={page} pages={pages} shown={entries.length} href={(p) => url({ page: p })} />
          </>
        )}
      </ListCard>
    </>
  );
}
