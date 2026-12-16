import Link from "next/link";
import { redirect } from "next/navigation";
import { ledgerContext } from "@/lib/context";
import { importedMessage } from "@/lib/imports/fields";
import { AGING_BUCKETS, agedReceivables, listCustomers, owedOnInvoices } from "@/lib/invoicing";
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

export const metadata = { title: "Customers" };

const FILTERS = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "inactive", label: "Inactive" },
] as const;

/**
 * Customers, laid out like the invoice list: what they owe, then one card with search, the table
 * and paging. "New customer" opens a pop-up over the list (customers/@modal); saving comes back here.
 */
export default async function CustomersPage({ searchParams }: PageProps<"/customers">) {
  const sp = await searchParams;
  // Old links asked for the form on this page (?new=1); it is its own page now.
  if (sp.new === "1" || sp.returnTo === "invoice") {
    redirect(sp.returnTo === "invoice" ? "/customers/new?returnTo=invoice" : "/customers/new");
  }
  const { db, companyId, company, multiCurrency, canWrite } = await ledgerContext();
  const imported = importedMessage("customers", sp);
  const today = todayIso();
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const filter = FILTERS.find((f) => f.key === sp.status)?.key ?? "all";
  const [customers, aging, earlier] = await Promise.all([
    listCustomers(db, companyId),
    agedReceivables(db, companyId, { asOf: today }),
    agedReceivables(db, companyId, { asOf: trendDate(today) }).then(owedOnInvoices),
  ]);
  const stats = owedOnInvoices(aging);
  const owedTrend = trend(stats.outstanding, earlier.outstanding);
  const byCustomer = new Map(aging.customers.map((c) => [c.customerId, c]));
  const needle = q.toLowerCase();
  const matching = customers.filter(
    (c) =>
      (filter === "all" || c.isActive === (filter === "active")) &&
      (!needle || [c.name, c.email, c.phone, c.taxId].some((v) => v?.toLowerCase().includes(needle))),
  );
  const { rows, total, page, pages } = slicePage(matching, Math.max(1, Math.floor(Number(sp.page)) || 1));
  const activeCount = customers.filter((c) => c.isActive).length;
  const owing = aging.customers.filter((c) => c.invoices.length > 0).length;
  const filtered = Boolean(q) || filter !== "all";
  const url = (o: { status?: string; page?: number }) => listUrl("/customers", { status: o.status ?? filter, q, page: o.page });

  return (
    <>
      <PageHeader
        title="Customers"
        subtitle="The people and businesses you invoice."
        actions={
          <>
            <ExportLink href="/export/customers" />
            {canWrite && (
              <>
                <Link href="/customers/import" className={btn.secondary}>
                  Import CSV
                </Link>
                <Link href="/customers/new" className={btn.primary}>
                  New customer
                </Link>
              </>
            )}
          </>
        }
      />
      {imported && <Notice className="mb-5">{imported}</Notice>}

      <StatStrip className="mb-5">
        <Stat
          title="Customers"
          subtitle={`${activeCount} active`}
          value={customers.length}
          note={customers.length - activeCount > 0 ? `${customers.length - activeCount} inactive` : "All active"}
        />
        <Stat
          title={`Owed to you${multiCurrency ? ` (${company.baseCurrency})` : ""}`}
          subtitle={`${owing} customer${owing === 1 ? "" : "s"} with unpaid invoices`}
          value={<Amount value={stats.outstanding} />}
          pill={<TrendPill trend={owedTrend} />}
          note={<TrendNote trend={owedTrend} />}
        />
        <Stat
          title={`Unused credit${multiCurrency ? ` (${company.baseCurrency})` : ""}`}
          subtitle="Paid in advance or credited"
          value={<Amount value={aging.credit} />}
          note="Apply it to invoices or refund it"
        />
      </StatStrip>

      <ListCard
        toolbar={
          <ListToolbar
            action="/customers"
            chips={FILTERS.map((f) => ({ label: f.label, href: url({ status: f.key }), active: filter === f.key }))}
            chipsLabel="Customer status"
            keep={{ status: filter }}
            search={{ placeholder: "Search name, email or phone", label: "Search customers", value: q }}
          />
        }
      >
        {rows.length === 0 ? (
          <EmptyState title={filtered ? "No customers match" : "No customers yet"}>
            {!filtered && canWrite && (
              <Link href="/customers/new" className="font-medium text-slate-900 underline">
                Add your first customer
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
                  {multiCurrency && <th className={th}>Currency</th>}
                  <th className={th}>Status</th>
                  <th className={thRight}>Overdue</th>
                  <th className={thRight}>Owed</th>
                  <th className={thRight}>Credit</th>
                  <th className={menuHead}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((c) => {
                  const ar = byCustomer.get(c.id);
                  const owed = ar ? toDbAmount(sum(AGING_BUCKETS.map((b) => ar.buckets[b]))) : "0";
                  const overdue = ar ? toDbAmount(sum(AGING_BUCKETS.filter((b) => b !== "current").map((b) => ar.buckets[b]))) : "0";
                  return (
                    <tr key={c.id} className={rowClickable}>
                      <td className={td}>
                        <ContactCell name={c.name}>
                          <Link href={`/customers/${c.id}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                            {c.name}
                          </Link>
                        </ContactCell>
                      </td>
                      <td className={`${td} text-slate-500`}>{c.email}</td>
                      <td className={`${td} whitespace-nowrap text-slate-500`}>{c.phone}</td>
                      {multiCurrency && <td className={td}>{c.currency ?? company.baseCurrency}</td>}
                      <td className={td}>{c.isActive ? <Badge tone="ok">Active</Badge> : <Badge>Inactive</Badge>}</td>
                      <td className={`${tdRight} text-red-700`}>
                        <Amount currency={listCurrency(null, company.baseCurrency)} value={overdue} blankZero />
                      </td>
                      <td className={tdRight}>
                        <Amount currency={listCurrency(null, company.baseCurrency)} value={owed} blankZero />
                      </td>
                      <td className={tdRight}>
                        <Amount currency={listCurrency(null, company.baseCurrency)} value={ar?.credit ?? "0"} blankZero />
                      </td>
                      <td className={menuCell}>
                        <RowMenu
                          label={c.name}
                          items={[
                            { href: `/customers/${c.id}`, label: "View" },
                            ...(c.isActive && canWrite
                              ? [
                                  { href: `/invoices/new?customer=${c.id}`, label: "New invoice" },
                                  { href: `/payments/new?customer=${c.id}`, label: "Record payment" },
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
