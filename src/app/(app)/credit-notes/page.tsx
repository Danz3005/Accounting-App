import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { countCreditNotes, creditNoteStats, listCreditNotes, type CreditNoteFilter } from "@/lib/invoicing";
import { counted, FlowStat, Stat, StatStrip } from "@/components/stats";
import { formatDate, todayIso } from "@/lib/dates";
import { RowMenu } from "@/components/list-controls";
import {
  ContactCell,
  DocLinks,
  ListCard,
  ListFooter,
  listCurrency,
  listHead,
  ListTable,
  ListTabs,
  ListToolbar,
  listUrl,
  menuCell,
  menuHead,
  pageOf,
  readListParams,
} from "@/components/list-page";
import { creditNoteTabs } from "@/components/paired-tabs";
import { Amount, btn, CreditNoteStatusBadge, EmptyState, ExportLink, PageHeader, td, tdRight, th, thRight, rowClickable, rowLink } from "@/components/ui";

export const metadata = { title: "Credit notes" };

const FILTERS: Array<{ key: CreditNoteFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "draft", label: "Drafts" },
  { key: "issued", label: "Issued" },
  { key: "unused", label: "Unused credit" },
  { key: "void", label: "Void" },
];

export default async function CreditNotesPage({ searchParams }: PageProps<"/credit-notes">) {
  const { db, companyId, company, multiCurrency, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const today = todayIso();
  const { q, range, requested, from, to } = readListParams(sp, today);
  const filter = FILTERS.find((f) => f.key === sp.status)?.key ?? "all";
  const opts = { filter, search: q, from, to };
  const [total, stats] = await Promise.all([countCreditNotes(db, companyId, opts), creditNoteStats(db, companyId, today)]);
  const base = multiCurrency ? ` (${company.baseCurrency})` : "";
  const { page, pages, offset, limit } = pageOf(total, requested);
  const rows = total === 0 ? [] : await listCreditNotes(db, companyId, { ...opts, limit, offset });
  const filtered = Boolean(q) || filter !== "all" || range !== "all";
  const url = (o: { status?: string; page?: number }) =>
    listUrl("/credit-notes", { status: o.status ?? filter, range, q, page: o.page });

  return (
    <>
      <PageHeader
        title="Credit notes"
        subtitle="Credit customers for returns, discounts and mistakes. Start from the invoice to credit it."
        actions={
          <>
            <ExportLink href={url({}).replace("/credit-notes", "/export/credit-notes")} />
            {canWrite && (
              <Link href="/credit-notes/new" className={btn.primary}>
                New credit note
              </Link>
            )}
          </>
        }
      />

      <StatStrip className="mb-5">
        <FlowStat title={`Credited${base}`} flow={stats.credited} noun="credit note" />
        <Stat
          title={`Unused credit${base}`}
          subtitle={`${counted(stats.unusedCount, "credit note")} with credit left`}
          value={<Amount value={stats.unused} />}
          note={stats.unusedCount > 0 ? "Apply it to invoices or refund it" : "All credit is used"}
          href="/credit-notes?status=unused"
        />
        <Stat
          title="Drafts"
          subtitle="Not yet issued"
          value={stats.drafts}
          note={stats.drafts > 0 ? "Issue them to post them to the ledger" : "Nothing waiting"}
          href="/credit-notes?status=draft"
        />
      </StatStrip>
      <ListCard
        toolbar={
          <>
          <ListTabs label="Credit notes" tabs={creditNoteTabs("/credit-notes")} />
          <ListToolbar
            action="/credit-notes"
            chips={FILTERS.map((f) => ({ label: f.label, href: url({ status: f.key }), active: filter === f.key }))}
            chipsLabel="Credit note status"
            keep={{ status: filter }}
            range={range}
            search={{ placeholder: "Search credit note # or customer", label: "Search credit notes", value: q }}
          />
          </>
        }
      >
        {rows.length === 0 ? (
          <EmptyState title={filtered ? "No credit notes match" : "No credit notes yet"}>
            {!filtered && "Open an issued invoice and choose Credit note to credit or return part of it."}
          </EmptyState>
        ) : (
          <>
            <ListTable>
              <thead className={listHead}>
                <tr>
                  <th className={th}>Date</th>
                  <th className={th}>Reference</th>
                  <th className={`${th} w-full`}>Contact</th>
                  <th className={th}>Invoice</th>
                  <th className={th}>Status</th>
                  <th className={thRight}>Total</th>
                  <th className={thRight}>Unused</th>
                  <th className={menuHead}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((c) => (
                  <tr key={c.id} className={rowClickable}>
                    <td className={`${td} whitespace-nowrap`}>{formatDate(c.issueDate)}</td>
                    <td className={td}>
                      <Link href={`/credit-notes/${c.id}`} className={`whitespace-nowrap font-medium text-slate-900 hover:underline ${rowLink}`}>
                        {c.label}
                      </Link>
                      {c.reference && <div className="max-w-56 truncate text-xs text-slate-500" title={c.reference}>{c.reference}</div>}
                    </td>
                    <td className={td}>
                      <ContactCell name={c.customerName} />
                    </td>
                    <td className={`${td} whitespace-nowrap`}>
                      <DocLinks docs={c.invoiceId && c.invoiceLabel ? [{ href: `/invoices/${c.invoiceId}`, label: c.invoiceLabel }] : []} empty="—" />
                    </td>
                    <td className={td}>
                      <CreditNoteStatusBadge status={c.status} unused={c.unused} />
                    </td>
                    <td className={tdRight}>
                      <Amount currency={listCurrency(c.currency, company.baseCurrency)} value={c.total} className={c.status === "void" ? "text-slate-400 line-through" : ""} />
                    </td>
                    <td className={tdRight}>{c.status === "issued" && <Amount currency={listCurrency(c.currency, company.baseCurrency)} value={c.unused} blankZero />}</td>
                    <td className={menuCell}>
                      <RowMenu
                        label={c.status === "draft" ? "draft credit note" : c.label}
                        items={[
                          { href: `/credit-notes/${c.id}`, label: "View" },
                          ...(c.status !== "draft"
                            ? [{ href: `/credit-notes/${c.id}/pdf`, label: "Download PDF", newTab: true }]
                            : canWrite
                              ? [{ href: `/credit-notes/${c.id}/edit`, label: "Edit draft" }]
                              : []),
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
            <ListFooter total={total} page={page} pages={pages} shown={rows.length} href={(p) => url({ page: p })} />
          </>
        )}
      </ListCard>
    </>
  );
}
