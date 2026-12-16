import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { listEntries } from "@/lib/ledger";
import { formatDate } from "@/lib/dates";
import { importedMessage } from "@/lib/imports/fields";
import { Amount, btn, Card, EmptyState, ExportLink, PageHeader, StatusBadge, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Journal" };

const FILTERS = [
  { key: undefined, label: "All" },
  { key: "posted", label: "Posted" },
  { key: "draft", label: "Drafts" },
] as const;

export default async function JournalPage({ searchParams }: PageProps<"/journal">) {
  const { db, companyId, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const status = sp.status === "draft" || sp.status === "posted" ? sp.status : undefined;
  const imported = importedMessage("journal", sp);
  const entries = await listEntries(db, companyId, { status, limit: 500 });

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
      {imported && (
        <p role="status" className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {imported}
        </p>
      )}
      <div className="mb-4 flex gap-1">
        {FILTERS.map((f) => (
          <Link
            key={f.label}
            href={f.key ? `/journal?status=${f.key}` : "/journal"}
            className={`rounded-md px-3 py-1.5 text-sm font-medium ${
              status === f.key ? "bg-neutral-100 text-neutral-950" : "text-neutral-500 hover:text-neutral-950"
            }`}
          >
            {f.label}
          </Link>
        ))}
      </div>
      <Card>
        {entries.length === 0 ? (
          <EmptyState title="No entries here yet" />
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>#</th>
                <th className={th}>Date</th>
                <th className={th}>Description</th>
                <th className={th}>Reference</th>
                <th className={th}>Status</th>
                <th className={thRight}>Debits</th>
                <th className={thRight}>Credits</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {entries.map((e) => (
                <tr key={e.id} className="hover:bg-neutral-50">
                  <td className={`${td} tabular-nums text-neutral-500`}>{e.entryNumber ?? "—"}</td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(e.entryDate)}</td>
                  <td className={td}>
                    <Link href={`/journal/${e.id}`} className="font-medium text-navy-800 hover:underline">
                      {e.description}
                    </Link>
                    {e.reversalOfId && <span className="ml-2 text-xs text-neutral-500">(reversal)</span>}
                  </td>
                  <td className={`${td} text-neutral-500`}>{e.reference}</td>
                  <td className={td}>
                    <StatusBadge status={e.status} reversed={e.isReversed} />
                  </td>
                  <td className={tdRight}>
                    <Amount value={e.totalDebit} />
                  </td>
                  <td className={tdRight}>
                    <Amount value={e.totalCredit} />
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
