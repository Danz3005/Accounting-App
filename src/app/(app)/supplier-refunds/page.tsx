import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { PAYMENT_METHOD_LABELS } from "@/lib/invoicing/payments";
import { countSupplierRefunds, listSupplierRefunds, supplierRefundStats } from "@/lib/purchasing";
import { counted, FlowStat, Stat, StatStrip } from "@/components/stats";
import { formatDate, todayIso } from "@/lib/dates";
import { money } from "@/lib/money";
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
  methodChips,
  pageOf,
  readListParams,
} from "@/components/list-page";
import { readMethod, refundTabs } from "@/components/paired-tabs";
import { Amount, Badge, EmptyState, ExportLink, PageHeader, td, tdRight, th, thRight, rowClickable, rowLink } from "@/components/ui";

export const metadata = { title: "Supplier refunds" };

/**
 * Supplier credit paid back to you: the "Received" tab of Refunds (customer refunds are "Given"). They
 * have no "New" button: they start from the supplier payment or credit note that holds the credit.
 */
export default async function SupplierRefundsPage({ searchParams }: PageProps<"/supplier-refunds">) {
  const sp = await searchParams;
  const { db, companyId, company, multiCurrency } = await ledgerContext();
  const today = todayIso();
  const { q, range, requested, from, to } = readListParams(sp, today);
  const method = readMethod(sp.method);
  const opts = { search: q, from, to, method: method === "all" ? undefined : method };
  const [total, stats] = await Promise.all([
    countSupplierRefunds(db, companyId, opts),
    supplierRefundStats(db, companyId, today),
  ]);
  const base = multiCurrency ? ` (${company.baseCurrency})` : "";
  const { page, pages, offset, limit } = pageOf(total, requested);
  const refunds = total === 0 ? [] : await listSupplierRefunds(db, companyId, { ...opts, limit, offset });
  const filtered = Boolean(q) || range !== "all" || method !== "all";
  const url = (p?: number, m: string = method) => listUrl("/supplier-refunds", { method: m, range, q, page: p });

  return (
    <>
      <PageHeader
        title="Refunds"
        subtitle="Credit paid back. Start a refund from the payment or credit note that holds the credit."
        actions={<ExportLink href={listUrl("/export/supplier-refunds", { range, q })} />}
      />
      <StatStrip className="mb-5">
        <FlowStat title={`Received back${base}`} flow={stats.received} noun="refund" />
        <Stat
          title={`Supplier credit you hold${base}`}
          subtitle="Unused payments and supplier credit notes"
          value={<Amount value={stats.creditHeld} />}
          note={money(stats.creditHeld).gt(0) ? "Apply it to bills or ask for a refund" : "No credit to claim back"}
        />
        <Stat
          title={`Received this year${base}`}
          subtitle={`${counted(stats.thisYearCount, "refund")} in ${today.slice(0, 4)}`}
          value={<Amount value={stats.thisYear} />}
          note={`From 1 January to ${formatDate(today)}`}
        />
      </StatStrip>
      <ListCard
        toolbar={
          <>
            <ListTabs label="Refunds" tabs={refundTabs("/supplier-refunds")} />
            <ListToolbar
              action="/supplier-refunds"
              chips={methodChips(PAYMENT_METHOD_LABELS, method, (m) => url(undefined, m))}
              chipsLabel="Method"
              keep={{ method }}
              range={range}
              search={{ placeholder: "Search reference or contact", label: "Search supplier refunds", value: q }}
            />
          </>
        }
      >
        {refunds.length === 0 ? (
          <EmptyState title={filtered ? "No supplier refunds match" : "No supplier refunds yet"}>
            {!filtered && "When a supplier pays back credit, open the supplier payment or credit note and choose Record refund."}
          </EmptyState>
        ) : (
          <>
            <ListTable>
              <thead className={listHead}>
                <tr>
                  <th className={th}>Date</th>
                  <th className={th}>Reference</th>
                  <th className={`${th} w-full`}>Contact</th>
                  <th className={th}>Method</th>
                  <th className={th}>Credit from</th>
                  <th className={th}>Deposited to</th>
                  <th className={thRight}>Amount</th>
                  <th className={menuHead}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {refunds.map((r) => (
                  <tr key={r.id} className={rowClickable}>
                    <td className={`${td} whitespace-nowrap`}>{formatDate(r.refundDate)}</td>
                    <td className={`${td} whitespace-nowrap`}>
                      <Link href={`/supplier-refunds/${r.id}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                        {r.label}
                      </Link>
                      {r.status === "void" && (
                        <span className="ml-2">
                          <Badge>Void</Badge>
                        </span>
                      )}
                      {r.reference && <span className="block text-xs text-slate-500">{r.reference}</span>}
                    </td>
                    <td className={td}>
                      <ContactCell name={r.supplierName} />
                    </td>
                    <td className={`${td} whitespace-nowrap`}>{PAYMENT_METHOD_LABELS[r.method]}</td>
                    <td className={td}>
                      <DocLinks
                        docs={[
                          {
                            href: r.paymentId !== null ? `/supplier-payments/${r.paymentId}` : `/supplier-credits/${r.creditId}`,
                            label: r.sourceLabel,
                          },
                        ]}
                        empty="—"
                      />
                    </td>
                    <td className={`${td} whitespace-nowrap`}>{r.depositAccountName}</td>
                    <td className={tdRight}>
                      <Amount
                        currency={listCurrency(r.currency, company.baseCurrency)}
                        value={r.amount}
                        className={r.status === "void" ? "text-slate-400 line-through" : ""}
                      />
                    </td>
                    <td className={menuCell}>
                      <RowMenu
                        label={r.label}
                        items={[
                          { href: `/supplier-refunds/${r.id}`, label: "View" },
                          { href: `/suppliers/${r.supplierId}`, label: "Open supplier" },
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
            <ListFooter total={total} page={page} pages={pages} shown={refunds.length} href={(p) => url(p)} />
          </>
        )}
      </ListCard>
    </>
  );
}
