import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { countSupplierCredits, listSupplierCredits, supplierCreditStats, type SupplierCreditFilter } from "@/lib/purchasing";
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
import {
  Amount,
  btn,
  EmptyState,
  ExportLink,
  PageHeader,
  rowClickable,
  rowLink,
  SupplierCreditStatusBadge,
  td,
  tdRight,
  th,
  thRight,
} from "@/components/ui";

export const metadata = { title: "Supplier credit notes" };

const FILTERS: Array<{ key: SupplierCreditFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "draft", label: "Drafts" },
  { key: "posted", label: "Posted" },
  { key: "unused", label: "Unused credit" },
  { key: "void", label: "Void" },
];

/** Supplier credit notes, laid out like the customer credit notes. "New credit note" opens a pop-up over the list. */
export default async function SupplierCreditsPage({ searchParams }: PageProps<"/supplier-credits">) {
  const { db, companyId, company, multiCurrency, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const today = todayIso();
  const { q, range, requested, from, to } = readListParams(sp, today);
  const filter = FILTERS.find((f) => f.key === sp.status)?.key ?? "all";
  const opts = { filter, search: q, from, to };
  const [total, stats] = await Promise.all([
    countSupplierCredits(db, companyId, opts),
    supplierCreditStats(db, companyId, today),
  ]);
  const base = multiCurrency ? ` (${company.baseCurrency})` : "";
  const { page, pages, offset, limit } = pageOf(total, requested);
  const rows = total === 0 ? [] : await listSupplierCredits(db, companyId, { ...opts, limit, offset });
  const filtered = Boolean(q) || filter !== "all" || range !== "all";
  const url = (o: { status?: string; page?: number }) =>
    listUrl("/supplier-credits", { status: o.status ?? filter, range, q, page: o.page });

  return (
    <>
      <PageHeader
        title="Credit notes"
        subtitle="Credit notes received from suppliers for returns, discounts and mistakes. Start from the bill to credit it."
        actions={
          <>
            <ExportLink href={url({}).replace("/supplier-credits", "/export/supplier-credits")} />
            {canWrite && (
              <Link href="/supplier-credits/new" className={btn.primary}>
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
          note={stats.unusedCount > 0 ? "Apply it to bills or ask for a refund" : "All credit is used"}
          href="/supplier-credits?status=unused"
        />
        <Stat
          title="Drafts"
          subtitle="Not yet posted"
          value={stats.drafts}
          note={stats.drafts > 0 ? "Post them to the ledger" : "Nothing waiting"}
          href="/supplier-credits?status=draft"
        />
      </StatStrip>
      <ListCard
        toolbar={
          <>
          <ListTabs label="Credit notes" tabs={creditNoteTabs("/supplier-credits")} />
          <ListToolbar
            action="/supplier-credits"
            chips={FILTERS.map((f) => ({ label: f.label, href: url({ status: f.key }), active: filter === f.key }))}
            chipsLabel="Supplier credit note status"
            keep={{ status: filter }}
            range={range}
            search={{ placeholder: "Search number, supplier, their number", label: "Search supplier credit notes", value: q }}
          />
          </>
        }
      >
        {rows.length === 0 ? (
          <EmptyState title={filtered ? "No supplier credit notes match" : "No supplier credit notes yet"}>
            {!filtered && "Open a posted bill and choose Credit note when the supplier credits part of it."}
          </EmptyState>
        ) : (
          <>
            <ListTable>
              <thead className={listHead}>
                <tr>
                  <th className={th}>Date</th>
                  <th className={th}>Reference</th>
                  <th className={`${th} w-full`}>Contact</th>
                  <th className={th}>Bill</th>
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
                    <td className={`${td} whitespace-nowrap`}>{formatDate(c.creditDate)}</td>
                    <td className={td}>
                      <Link href={`/supplier-credits/${c.id}`} className={`whitespace-nowrap font-medium text-slate-900 hover:underline ${rowLink}`}>
                        {c.label}
                      </Link>
                      {c.supplierReference && <div className="max-w-56 truncate text-xs text-slate-500" title={c.supplierReference}>{c.supplierReference}</div>}
                    </td>
                    <td className={td}>
                      <ContactCell name={c.supplierName} />
                    </td>
                    <td className={`${td} whitespace-nowrap`}>
                      <DocLinks docs={c.billId && c.billLabel ? [{ href: `/bills/${c.billId}`, label: c.billLabel }] : []} empty="—" />
                    </td>
                    <td className={td}>
                      <SupplierCreditStatusBadge status={c.status} unused={c.unused} />
                    </td>
                    <td className={tdRight}>
                      <Amount currency={listCurrency(c.currency, company.baseCurrency)} value={c.total} className={c.status === "void" ? "text-slate-400 line-through" : ""} />
                    </td>
                    <td className={tdRight}>{c.status === "posted" && <Amount currency={listCurrency(c.currency, company.baseCurrency)} value={c.unused} blankZero />}</td>
                    <td className={menuCell}>
                      <RowMenu
                        label={c.status === "draft" ? "draft supplier credit note" : c.label}
                        items={[
                          { href: `/supplier-credits/${c.id}`, label: "View" },
                          ...(c.status === "draft" && canWrite ? [{ href: `/supplier-credits/${c.id}/edit`, label: "Edit draft" }] : []),
                          { href: `/suppliers/${c.supplierId}`, label: "Open supplier" },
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
