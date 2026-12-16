import Link from "next/link";
import { redirect } from "next/navigation";
import { ledgerContext } from "@/lib/context";
import { AGING_BUCKETS } from "@/lib/invoicing/aging";
import { importedMessage } from "@/lib/imports/fields";
import { agedPayables, listSuppliers, owedOnBills } from "@/lib/purchasing";
import { todayIso } from "@/lib/dates";
import { sum, toDbAmount } from "@/lib/money";
import { trend, trendDate } from "@/lib/trend";
import { Stat, StatStrip, TrendNote, TrendPill } from "@/components/stats";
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
  slicePage,
  listCurrency,
} from "@/components/list-page";
import { Amount, Badge, btn, EmptyState, ExportLink, Notice, PageHeader, rowClickable, rowLink, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Suppliers" };

const FILTERS = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "inactive", label: "Inactive" },
] as const;

/** Suppliers, laid out like the customer and invoice lists. "New supplier" opens a pop-up over the list. */
export default async function SuppliersPage({ searchParams }: PageProps<"/suppliers">) {
  const sp = await searchParams;
  // Old links asked for the form on this page (?new=1, returnTo=bill|receipt); it is its own page now.
  if (sp.new === "1" || sp.returnTo === "bill" || sp.returnTo === "receipt") {
    redirect(sp.returnTo === "bill" || sp.returnTo === "receipt" ? `/suppliers/new?returnTo=${sp.returnTo}` : "/suppliers/new");
  }
  const { db, companyId, company, multiCurrency, canWrite } = await ledgerContext();
  const imported = importedMessage("suppliers", sp);
  const today = todayIso();
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const filter = FILTERS.find((f) => f.key === sp.status)?.key ?? "all";
  const [suppliers, aging, earlier] = await Promise.all([
    listSuppliers(db, companyId),
    agedPayables(db, companyId, { asOf: today }),
    agedPayables(db, companyId, { asOf: trendDate(today) }).then(owedOnBills),
  ]);
  const stats = owedOnBills(aging);
  const owedTrend = trend(stats.outstanding, earlier.outstanding);
  const overdueTrend = trend(stats.overdue, earlier.overdue);
  const bySupplier = new Map(aging.suppliers.map((s) => [s.supplierId, s]));
  const needle = q.toLowerCase();
  const matching = suppliers.filter(
    (s) =>
      (filter === "all" || s.isActive === (filter === "active")) &&
      (!needle || [s.name, s.email, s.phone, s.taxId].some((v) => v?.toLowerCase().includes(needle))),
  );
  const { rows, total, page, pages } = slicePage(matching, Math.max(1, Math.floor(Number(sp.page)) || 1));
  const activeCount = suppliers.filter((s) => s.isActive).length;
  const filtered = Boolean(q) || filter !== "all";
  const url = (o: { status?: string; page?: number }) => listUrl("/suppliers", { status: o.status ?? filter, q, page: o.page });

  return (
    <>
      <PageHeader
        title="Suppliers"
        subtitle="The businesses you buy from."
        actions={
          <>
            <ExportLink href="/export/suppliers" />
            {canWrite && (
              <>
                <Link href="/suppliers/import" className={btn.secondary}>
                  Import CSV
                </Link>
                <Link href="/suppliers/new" className={btn.primary}>
                  New supplier
                </Link>
              </>
            )}
          </>
        }
      />
      {imported && <Notice className="mb-5">{imported}</Notice>}

      <StatStrip className="mb-5">
        <Stat
          title="Suppliers"
          subtitle={`${activeCount} active`}
          value={suppliers.length}
          note={suppliers.length - activeCount > 0 ? `${suppliers.length - activeCount} inactive` : "All active"}
        />
        <Stat
          title={`You owe${multiCurrency ? ` (${company.baseCurrency})` : ""}`}
          subtitle={`${stats.outstandingCount} unpaid bill${stats.outstandingCount === 1 ? "" : "s"}`}
          value={<Amount value={stats.outstanding} />}
          pill={<TrendPill trend={owedTrend} />}
          note={<TrendNote trend={owedTrend} />}
        />
        <Stat
          title={`Overdue${multiCurrency ? ` (${company.baseCurrency})` : ""}`}
          subtitle={`${stats.overdueCount} past due date`}
          value={<Amount value={stats.overdue} />}
          pill={<TrendPill trend={overdueTrend} />}
          note={<TrendNote trend={overdueTrend} />}
        />
      </StatStrip>

      <ListCard
        toolbar={
          <ListToolbar
            action="/suppliers"
            chips={FILTERS.map((f) => ({ label: f.label, href: url({ status: f.key }), active: filter === f.key }))}
            chipsLabel="Supplier status"
            keep={{ status: filter }}
            search={{ placeholder: "Search name, email or phone", label: "Search suppliers", value: q }}
          />
        }
      >
        {rows.length === 0 ? (
          <EmptyState title={filtered ? "No suppliers match" : "No suppliers yet"}>
            {!filtered && canWrite && (
              <Link href="/suppliers/new" className="font-medium text-slate-900 underline">
                Add your first supplier
              </Link>
            )}
          </EmptyState>
        ) : (
          <>
            <ListTable>
              <thead className={listHead}>
                <tr>
                  <th className={`${th} w-full`}>Name</th>
                  <th className={th}>Email</th>
                  <th className={th}>Phone</th>
                  <th className={th}>Terms</th>
                  {multiCurrency && <th className={th}>Currency</th>}
                  <th className={th}>Status</th>
                  <th className={thRight}>Overdue</th>
                  <th className={thRight}>You owe</th>
                  <th className={menuHead}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((s) => {
                  const ap = bySupplier.get(s.id);
                  const overdue = ap ? toDbAmount(sum(AGING_BUCKETS.filter((b) => b !== "current").map((b) => ap.buckets[b]))) : "0";
                  return (
                    <tr key={s.id} className={rowClickable}>
                      <td className={td}>
                        <ContactCell name={s.name}>
                          <Link href={`/suppliers/${s.id}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                            {s.name}
                          </Link>
                        </ContactCell>
                      </td>
                      <td className={`${td} text-slate-500`}>{s.email}</td>
                      <td className={`${td} whitespace-nowrap text-slate-500`}>{s.phone}</td>
                      <td className={`${td} whitespace-nowrap text-slate-500`}>
                        {s.paymentTermsDays === 0 ? "On receipt" : `Net ${s.paymentTermsDays}`}
                      </td>
                      {multiCurrency && <td className={td}>{s.currency ?? company.baseCurrency}</td>}
                      <td className={td}>{s.isActive ? <Badge tone="ok">Active</Badge> : <Badge>Inactive</Badge>}</td>
                      <td className={`${tdRight} text-red-700`}>
                        <Amount currency={listCurrency(null, company.baseCurrency)} value={overdue} blankZero />
                      </td>
                      <td className={tdRight}>
                        <Amount currency={listCurrency(null, company.baseCurrency)} value={ap?.total ?? "0"} blankZero />
                      </td>
                      <td className={menuCell}>
                        <RowMenu
                          label={s.name}
                          items={[
                            { href: `/suppliers/${s.id}`, label: "View" },
                            ...(s.isActive && canWrite
                              ? [
                                  { href: `/bills/new?supplier=${s.id}`, label: "New bill" },
                                  { href: `/supplier-payments/new?supplier=${s.id}`, label: "Pay supplier" },
                                ]
                              : []),
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </ListTable>
            <ListFooter total={total} page={page} pages={pages} shown={rows.length} href={(p) => url({ page: p })} />
          </>
        )}
      </ListCard>
    </>
  );
}
