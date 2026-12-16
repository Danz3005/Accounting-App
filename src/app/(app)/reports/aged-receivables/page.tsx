import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { AGING_BUCKET_LABELS, AGING_BUCKETS, agedReceivables } from "@/lib/invoicing";
import { formatDate, isIsoDate, todayIso } from "@/lib/dates";
import { formatMoney, money } from "@/lib/money";
import { Amount, Badge, btn, Card, EmptyState, ExportLink, input, label, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Aged receivables" };

export default async function AgedReceivablesPage({ searchParams }: PageProps<"/reports/aged-receivables">) {
  const { db, company, companyId } = await ledgerContext();
  const sp = await searchParams;
  const asOf = typeof sp.asOf === "string" && isIsoDate(sp.asOf) ? sp.asOf : todayIso();
  const detail = sp.detail === "1";
  const ar = await agedReceivables(db, companyId, { asOf });
  const cols = AGING_BUCKETS.length + 3;

  return (
    <>
      <PageHeader
        title="Aged receivables"
        subtitle={`${company.name} · owed as of ${formatDate(asOf)} · ${company.baseCurrency}`}
        actions={
          <>
            {ar.matches ? (
              <Badge tone="green">Matches Accounts Receivable</Badge>
            ) : (
              <Badge tone="amber">
                Accounts Receivable <Amount value={ar.ledgerBalance} className="mx-1" /> differs by{" "}
                <Amount value={ar.difference} className="ml-1" />
              </Badge>
            )}
            <ExportLink href={`/export/aged-receivables?asOf=${asOf}`} />
          </>
        }
      />
      <form className="mb-4 flex flex-wrap items-end gap-3" method="get">
        <div>
          <label className={label} htmlFor="asOf">As of</label>
          <input id="asOf" name="asOf" type="date" defaultValue={asOf} className={input} />
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm text-neutral-700">
          <input type="checkbox" name="detail" value="1" defaultChecked={detail} /> Show invoices
        </label>
        <button type="submit" className={btn.secondary}>
          Update
        </button>
      </form>
      <Card>
        {ar.customers.length === 0 ? (
          <EmptyState title="Nothing was owed on this date" />
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Customer</th>
                {AGING_BUCKETS.map((b) => (
                  <th key={b} className={thRight}>
                    {AGING_BUCKET_LABELS[b]}
                  </th>
                ))}
                <th className={thRight} title="Payments and credit notes not yet applied to an invoice">
                  Credit
                </th>
                <th className={thRight}>Total</th>
              </tr>
            </thead>
            {ar.customers.map((c) => (
              <tbody key={c.customerId} className="divide-y divide-neutral-100 border-t border-neutral-100">
                <tr className="hover:bg-neutral-50">
                  <td className={`${td} font-medium`}>
                    <Link href={`/customers/${c.customerId}`} className="hover:underline">
                      {c.name}
                    </Link>
                    <span className="ml-2 text-xs text-neutral-400">
                      {c.invoices.length} invoice{c.invoices.length === 1 ? "" : "s"}
                    </span>
                    <Link
                      href={`/customers/${c.customerId}/statement?to=${asOf}`}
                      className="ml-2 text-xs font-normal text-neutral-500 underline hover:text-neutral-900"
                    >
                      Statement
                    </Link>
                  </td>
                  {AGING_BUCKETS.map((b) => (
                    <td key={b} className={tdRight}>
                      <Amount value={c.buckets[b]} blankZero />
                    </td>
                  ))}
                  <td className={tdRight}>
                    {!money(c.credit).isZero() && <Amount value={money(c.credit).neg().toFixed(4)} />}
                  </td>
                  <td className={`${tdRight} font-medium`}>
                    <Amount value={c.total} />
                  </td>
                </tr>
                {detail &&
                  c.invoices.map((i) => (
                    <tr key={i.id} className="text-neutral-500">
                      <td className={`${td} pl-8`}>
                        <Link href={`/invoices/${i.id}`} className="hover:underline">
                          {i.label}
                        </Link>
                        <span className="ml-2 text-xs">
                          due {formatDate(i.dueDate)}
                          {i.daysPastDue > 0 && ` · ${i.daysPastDue} day${i.daysPastDue === 1 ? "" : "s"} late`}
                          {i.currency && i.foreignBalance && ` · ${i.currency} ${formatMoney(i.foreignBalance)}`}
                        </span>
                      </td>
                      {AGING_BUCKETS.map((b) => (
                        <td key={b} className={tdRight}>
                          {b === i.bucket && <Amount value={i.balance} />}
                        </td>
                      ))}
                      <td className={tdRight} />
                      <td className={tdRight} />
                    </tr>
                  ))}
              </tbody>
            ))}
            <tfoot className="border-t-2 border-neutral-300 bg-neutral-50 font-semibold">
              {!money(ar.revaluation).isZero() && (
                <tr className="font-normal">
                  <td className={td} colSpan={AGING_BUCKETS.length + 1 + 1}>
                    Revaluation of foreign receivables on this date 
                    <span className="text-xs text-neutral-500">(unrealised, undone the next day)</span>
                  </td>
                  <td className={tdRight}>
                    <Amount value={ar.revaluation} />
                  </td>
                </tr>
              )}
              <tr>
                <td className={td}>Total</td>
                {AGING_BUCKETS.map((b) => (
                  <td key={b} className={tdRight}>
                    <Amount value={ar.totals[b]} />
                  </td>
                ))}
                <td className={tdRight}>
                  {!money(ar.credit).isZero() && <Amount value={money(ar.credit).neg().toFixed(4)} />}
                </td>
                <td className={`${tdRight} border-b-4 border-double border-neutral-400`}>
                  <Amount value={ar.total} />
                </td>
              </tr>
              {!ar.matches && (
                <tr className="text-xs font-normal text-neutral-500">
                  <td className={td} colSpan={cols}>
                    The ledger&apos;s Accounts Receivable differs from unpaid invoices less customer credit, usually
                    because of a manual journal entry to that account.
                  </td>
                </tr>
              )}
            </tfoot>
          </table>
        )}
      </Card>
    </>
  );
}
