import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { AGING_BUCKET_LABELS, AGING_BUCKETS } from "@/lib/invoicing/aging";
import { agedPayables } from "@/lib/purchasing";
import { formatDate, isIsoDate, todayIso } from "@/lib/dates";
import { formatMoney, money } from "@/lib/money";
import { Amount, Badge, btn, Card, EmptyState, ExportLink, input, label, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Aged payables" };

export default async function AgedPayablesPage({ searchParams }: PageProps<"/reports/aged-payables">) {
  const { db, company, companyId } = await ledgerContext();
  const sp = await searchParams;
  const asOf = typeof sp.asOf === "string" && isIsoDate(sp.asOf) ? sp.asOf : todayIso();
  const detail = sp.detail === "1";
  const ar = await agedPayables(db, companyId, { asOf });
  const cols = AGING_BUCKETS.length + 3;

  return (
    <>
      <PageHeader
        title="Aged payables"
        subtitle={`${company.name} · owed to suppliers as of ${formatDate(asOf)} · ${company.baseCurrency}`}
        actions={
          <>
            {ar.matches ? (
              <Badge tone="green">Matches Accounts Payable</Badge>
            ) : (
              <Badge tone="amber">
                Accounts Payable <Amount value={ar.ledgerBalance} className="mx-1" /> differs by{" "}
                <Amount value={ar.difference} className="ml-1" />
              </Badge>
            )}
            <ExportLink href={`/export/aged-payables?asOf=${asOf}`} />
          </>
        }
      />
      <form className="mb-4 flex flex-wrap items-end gap-3" method="get">
        <div>
          <label className={label} htmlFor="asOf">As of</label>
          <input id="asOf" name="asOf" type="date" defaultValue={asOf} className={input} />
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm text-neutral-700">
          <input type="checkbox" name="detail" value="1" defaultChecked={detail} /> Show bills
        </label>
        <button type="submit" className={btn.secondary}>
          Update
        </button>
      </form>
      <Card>
        {ar.suppliers.length === 0 ? (
          <EmptyState title="Nothing was owed to suppliers on this date" />
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Supplier</th>
                {AGING_BUCKETS.map((b) => (
                  <th key={b} className={thRight}>
                    {AGING_BUCKET_LABELS[b]}
                  </th>
                ))}
                <th className={thRight} title="Payments and supplier credit notes not yet applied to a bill">
                  Credit
                </th>
                <th className={thRight}>Total</th>
              </tr>
            </thead>
            {ar.suppliers.map((c) => (
              <tbody key={c.supplierId} className="divide-y divide-neutral-100 border-t border-neutral-100">
                <tr className="hover:bg-neutral-50">
                  <td className={`${td} font-medium`}>
                    <Link href={`/suppliers/${c.supplierId}`} className="hover:underline">
                      {c.name}
                    </Link>
                    <span className="ml-2 text-xs text-neutral-400">
                      {c.bills.length} bill{c.bills.length === 1 ? "" : "s"}
                    </span>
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
                  c.bills.map((i) => (
                    <tr key={i.id} className="text-neutral-500">
                      <td className={`${td} pl-8`}>
                        <Link href={`/bills/${i.id}`} className="hover:underline">
                          {i.label}
                        </Link>
                        {i.supplierReference && <span className="ml-1 text-xs">({i.supplierReference})</span>}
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
                  <td className={td} colSpan={AGING_BUCKETS.length + 2}>
                    Revaluation of foreign payables on this date 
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
                    The ledger&apos;s Accounts Payable differs from unpaid bills less supplier credit, usually because of
                    a manual journal entry to that account (for example a supplier paid by journal entry instead of a
                    supplier payment).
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
