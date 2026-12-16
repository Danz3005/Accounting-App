import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { ACCOUNT_TYPE_LABELS, trialBalance } from "@/lib/ledger";
import { formatDate, isIsoDate, todayIso } from "@/lib/dates";
import { Amount, Badge, btn, Card, EmptyState, ExportLink, input, label, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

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
            {tb.balanced ? <Badge tone="green">In balance</Badge> : <Badge tone="red">Out of balance</Badge>}
            <ExportLink href={`/export/trial-balance?asOf=${asOf}${includeZero ? "&zero=1" : ""}`} />
          </>
        }
      />
      <form className="mb-4 flex flex-wrap items-end gap-3" method="get">
        <div>
          <label className={label} htmlFor="asOf">As of</label>
          <input id="asOf" name="asOf" type="date" defaultValue={asOf} className={input} />
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm text-neutral-700">
          <input type="checkbox" name="zero" value="1" defaultChecked={includeZero} /> Show zero balances
        </label>
        <button type="submit" className={btn.secondary}>
          Update
        </button>
      </form>
      <Card>
        {tb.rows.length === 0 ? (
          <EmptyState title="No posted activity up to this date" />
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={`${th} w-28`}>Code</th>
                <th className={th}>Account</th>
                <th className={th}>Type</th>
                <th className={thRight}>Debit</th>
                <th className={thRight}>Credit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {tb.rows.map((r) => (
                <tr key={r.accountId} className="hover:bg-neutral-50">
                  <td className={`${td} tabular-nums text-neutral-500`}>{r.code}</td>
                  <td className={td}>
                    <Link href={`/accounts/${r.accountId}?to=${asOf}`} className="hover:underline">
                      {r.name}
                    </Link>
                  </td>
                  <td className={`${td} text-neutral-500`}>{ACCOUNT_TYPE_LABELS[r.type]}</td>
                  <td className={tdRight}>
                    <Amount value={r.debitBalance} blankZero />
                  </td>
                  <td className={tdRight}>
                    <Amount value={r.creditBalance} blankZero />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t-2 border-neutral-300 bg-neutral-50 font-semibold">
              <tr>
                <td className={td} colSpan={3}>
                  Total
                </td>
                <td className={`${tdRight} border-b-4 border-double border-neutral-400`}>
                  <Amount value={tb.totalDebit} />
                </td>
                <td className={`${tdRight} border-b-4 border-double border-neutral-400`}>
                  <Amount value={tb.totalCredit} />
                </td>
              </tr>
            </tfoot>
          </table>
        )}
      </Card>
    </>
  );
}
