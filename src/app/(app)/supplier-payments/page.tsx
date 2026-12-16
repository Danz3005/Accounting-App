import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { PAYMENT_METHOD_LABELS } from "@/lib/invoicing/payments";
import { billStats, countSupplierPayments, listSupplierPayments, supplierPaymentStats } from "@/lib/purchasing";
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
import { paymentTabs, readMethod } from "@/components/paired-tabs";
import { Amount, Badge, btn, EmptyState, ExportLink, PageHeader, td, tdRight, th, thRight, rowClickable, rowLink } from "@/components/ui";

export const metadata = { title: "Supplier payments" };

/** Payments made to suppliers: the "Made" tab of Payments (customer payments are "Received"). */
export default async function SupplierPaymentsPage({ searchParams }: PageProps<"/supplier-payments">) {
  const sp = await searchParams;
  const { db, companyId, company, multiCurrency, canWrite } = await ledgerContext();
  const today = todayIso();
  const { q, range, requested, from, to } = readListParams(sp, today);
  const method = readMethod(sp.method);
  const opts = { search: q, from, to, method: method === "all" ? undefined : method };
  const [total, stats, bills] = await Promise.all([
    countSupplierPayments(db, companyId, opts),
    supplierPaymentStats(db, companyId, today),
    billStats(db, companyId, today),
  ]);
  const base = multiCurrency ? ` (${company.baseCurrency})` : "";
  const { page, pages, offset, limit } = pageOf(total, requested);
  const payments = total === 0 ? [] : await listSupplierPayments(db, companyId, { ...opts, limit, offset });
  const filtered = Boolean(q) || range !== "all" || method !== "all";
  const url = (p?: number, m: string = method) => listUrl("/supplier-payments", { method: m, range, q, page: p });

  return (
    <>
      <PageHeader
        title="Payments"
        subtitle="Money paid to suppliers, applied to their bills or held as credit."
        actions={
          <>
            <ExportLink href={listUrl("/export/supplier-payments", { range, q })} />
            {canWrite && (
              <Link href="/supplier-payments/new" className={btn.primary}>
                Pay supplier
              </Link>
            )}
          </>
        }
      />
      <StatStrip className="mb-5">
        <FlowStat title={`Paid${base}`} flow={stats.paid} noun="payment" />
        <Stat
          title={`Unapplied${base}`}
          subtitle={`${counted(stats.unappliedCount, "payment")} with money left`}
          value={<Amount value={stats.unapplied} />}
          note={stats.unappliedCount > 0 ? "Apply it to bills or ask for a refund" : "Every payment is applied"}
        />
        <Stat
          title={`Still to pay${base}`}
          subtitle={counted(bills.outstandingCount, "unpaid bill")}
          value={<Amount value={bills.outstanding} />}
          note={bills.overdueCount > 0 ? <><Amount value={bills.overdue} /> overdue</> : "Nothing overdue"}
          href="/bills?status=unpaid"
        />
      </StatStrip>
      <ListCard
        toolbar={
          <>
            <ListTabs label="Payments" tabs={paymentTabs("/supplier-payments")} />
            <ListToolbar
              action="/supplier-payments"
              chips={methodChips(PAYMENT_METHOD_LABELS, method, (m) => url(undefined, m))}
              chipsLabel="Method"
              keep={{ method }}
              range={range}
              search={{ placeholder: "Search reference or contact", label: "Search supplier payments", value: q }}
            />
          </>
        }
      >
        {payments.length === 0 ? (
          <EmptyState title={filtered ? "No supplier payments match" : "No supplier payments yet"}>
            {!filtered && canWrite && (
              <Link href="/supplier-payments/new" className="font-medium text-slate-900 underline">
                Record your first supplier payment
              </Link>
            )}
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
                  <th className={th}>Applied to</th>
                  <th className={th}>Paid from</th>
                  <th className={thRight}>Amount</th>
                  <th className={menuHead}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payments.map((p) => (
                  <tr key={p.id} className={rowClickable}>
                    <td className={`${td} whitespace-nowrap`}>{formatDate(p.paymentDate)}</td>
                    <td className={`${td} whitespace-nowrap`}>
                      <Link href={`/supplier-payments/${p.id}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                        {p.label}
                      </Link>
                      {p.status === "void" && (
                        <span className="ml-2">
                          <Badge>Void</Badge>
                        </span>
                      )}
                      {p.reference && <span className="block text-xs text-slate-500">{p.reference}</span>}
                    </td>
                    <td className={td}>
                      <ContactCell name={p.supplierName} />
                    </td>
                    <td className={`${td} whitespace-nowrap`}>{PAYMENT_METHOD_LABELS[p.method]}</td>
                    <td className={td}>
                      <DocLinks
                        docs={p.appliedTo.map((i) => ({ href: `/bills/${i.id}`, label: i.label }))}
                        empty={p.status === "void" ? "—" : "Unapplied"}
                      />
                    </td>
                    <td className={`${td} whitespace-nowrap`}>{p.paidFromAccountName}</td>
                    <td className={tdRight}>
                      <Amount
                        currency={listCurrency(p.currency, company.baseCurrency)}
                        value={p.amount}
                        className={p.status === "void" ? "text-slate-400 line-through" : ""}
                      />
                      {p.status === "posted" && p.appliedTo.length > 0 && !money(p.unused).isZero() && (
                        <span className="block text-xs text-slate-500">
                          <Amount value={p.unused} /> credit
                        </span>
                      )}
                    </td>
                    <td className={menuCell}>
                      <RowMenu
                        label={p.label}
                        items={[
                          { href: `/supplier-payments/${p.id}`, label: "View" },
                          { href: `/suppliers/${p.supplierId}`, label: "Open supplier" },
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
            <ListFooter total={total} page={page} pages={pages} shown={payments.length} href={(p) => url(p)} />
          </>
        )}
      </ListCard>
    </>
  );
}
