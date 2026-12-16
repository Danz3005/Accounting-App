import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { ACCOUNT_TYPE_LABELS, trialBalance } from "@/lib/ledger";
import { formatDate, isIsoDate, todayIso } from "@/lib/dates";
import { FilterForm } from "@/components/filter-form";
import { Amount, BalancedPill, Card, EmptyState, ExportLink, input, label, PageHeader, td, tdRight, th, thRight, checkboxLabel, TableScroll, rowClickable, rowLink, BoxTitle } from "@/components/ui";

export const metadata = { title: "Trial balance" };

export default async function TrialBalancePage({ searchParams }: PageProps<"/reports/trial-balance">) {
  const { db, company, companyId } = await ledgerContext();
  const sp = await searchParams;
  const asOf = typeof sp.asOf === "string" && isIsoDate(sp.asOf) ? sp.asOf : todayIso();
  const includeZero = sp.zero === "1";
  const tb = await trialBalance(db, companyId, { asOf, includeZero });

  return (
    <>
      <PageHeader
        title="Trial balance"
        subtitle={`${company.name} · as of ${formatDate(asOf)} · ${company.baseCurrency}`}
        actions={
          <>
            <BalancedPill balanced={tb.balanced} yes="In balance" no="Out of balance" />
            <ExportLink href={`/export/trial-balance?asOf=${asOf}${includeZero ? "&zero=1" : ""}`} />
          </>
        }
      />
      <FilterForm stretch action="/reports/trial-balance">
        <div>
          <label className={label} htmlFor="asOf">As of</label>
          <input id="asOf" name="asOf" type="date" defaultValue={asOf} className={input} />
        </div>
        <label className={checkboxLabel}>
          <input type="checkbox" name="zero" value="1" defaultChecked={includeZero} /> Show zero balances
        </label>
      </FilterForm>
      <BoxTitle count={tb.rows.length}>Account balances</BoxTitle>
      <Card>
        {tb.rows.length === 0 ? (
          <EmptyState title="No posted activity up to this date" />
        ) : (
          <TableScroll>
            <table className="w-full">
              <thead className="border-b border-slate-200">
                <tr>
                  <th className={`${th} w-28`}>Code</th>
                  <th className={th}>Account</th>
                  <th className={th}>Type</th>
                  <th className={thRight}>Debit</th>
                  <th className={thRight}>Credit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {tb.rows.map((r) => (
                  <tr key={r.accountId} className={rowClickable}>
                    <td className={`${td} tabular-nums text-slate-500`}>{r.code}</td>
                    <td className={td}>
                      <Link href={`/accounts/${r.accountId}?to=${asOf}`} className={`hover:underline ${rowLink}`}>
                        {r.name}
                      </Link>
                    </td>
                    <td className={`${td} text-slate-500`}>{ACCOUNT_TYPE_LABELS[r.type]}</td>
                    <td className={tdRight}>
                      <Amount value={r.debitBalance} blankZero />
                    </td>
                    <td className={tdRight}>
                      <Amount value={r.creditBalance} blankZero />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-slate-300 bg-slate-50 font-semibold">
                <tr>
                  <td className={td} colSpan={3}>
                    Total
                  </td>
                  <td className={`${tdRight} border-b-4 border-double border-slate-400`}>
                    <Amount value={tb.totalDebit} />
                  </td>
                  <td className={`${tdRight} border-b-4 border-double border-slate-400`}>
                    <Amount value={tb.totalCredit} />
                  </td>
                </tr>
              </tfoot>
            </table>
          </TableScroll>
        )}
      </Card>
    </>
  );
}
