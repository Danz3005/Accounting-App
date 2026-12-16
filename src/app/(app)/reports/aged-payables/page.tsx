import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { AGING_BUCKET_LABELS, AGING_BUCKETS } from "@/lib/invoicing/aging";
import { agedPayables } from "@/lib/purchasing";
import { formatDate, isIsoDate, todayIso } from "@/lib/dates";
import { formatMoney, money } from "@/lib/money";
import { FilterForm } from "@/components/filter-form";
import { Amount, Badge, Card, EmptyState, ExportLink, input, label, PageHeader, td, tdRight, th, thRight, checkboxLabel, TableScroll, rowClickable, rowLink, BoxTitle } from "@/components/ui";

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
              <Badge tone="ok">Matches Accounts Payable</Badge>
            ) : (
              <Badge tone="critical">
                Accounts Payable <Amount value={ar.ledgerBalance} className="mx-1" /> differs by{" "}
                <Amount value={ar.difference} className="ml-1" />
              </Badge>
            )}
            <ExportLink href={`/export/aged-payables?asOf=${asOf}`} />
          </>
        }
      />
      <FilterForm stretch action="/reports/aged-payables">
        <div>
          <label className={label} htmlFor="asOf">As of</label>
          <input id="asOf" name="asOf" type="date" defaultValue={asOf} className={input} />
        </div>
        <label className={checkboxLabel}>
          <input type="checkbox" name="detail" value="1" defaultChecked={detail} /> Show bills
        </label>
      </FilterForm>
      <BoxTitle count={ar.suppliers.length}>By supplier</BoxTitle>
      <Card>
        {ar.suppliers.length === 0 ? (
          <EmptyState title="Nothing was owed to suppliers on this date" />
        ) : (
          <TableScroll>
            <table className="w-full">
              <thead className="border-b border-slate-200">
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
                <tbody key={c.supplierId} className="divide-y divide-slate-100 border-t border-slate-100">
                  <tr className={rowClickable}>
                    <td className={`${td} font-medium`}>
                      <Link href={`/suppliers/${c.supplierId}`} className={`hover:underline ${rowLink}`}>
                        {c.name}
                      </Link>
                      <span className="ml-2 text-xs text-slate-400">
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
                      <tr key={i.id} className={`text-slate-500 ${rowClickable}`}>
                        <td className={`${td} pl-8`}>
                          <Link href={`/bills/${i.id}`} className={`hover:underline ${rowLink}`}>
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
              <tfoot className="border-t-2 border-slate-300 bg-slate-50 font-semibold">
                {!money(ar.revaluation).isZero() && (
                  <tr className="font-normal">
                    <td className={td} colSpan={cols - 1}>
                      Revaluation of foreign payables on this date{" "}
                      <span className="text-xs text-slate-500">(unrealised, undone the next day)</span>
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
                  <td className={`${tdRight} border-b-4 border-double border-slate-400`}>
                    <Amount value={ar.total} />
                  </td>
                </tr>
                {!ar.matches && (
                  <tr className="text-xs font-normal text-slate-500">
                    <td className={td} colSpan={cols}>
                      The ledger&apos;s Accounts Payable differs from unpaid bills less supplier credit, usually because of
                      a manual journal entry to that account (for example a supplier paid by journal entry instead of a
                      supplier payment).
                    </td>
                  </tr>
                )}
              </tfoot>
            </table>
          </TableScroll>
        )}
      </Card>
    </>
  );
}
