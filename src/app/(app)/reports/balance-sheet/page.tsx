import { ledgerContext } from "@/lib/context";
import { balanceSheet } from "@/lib/ledger";
import { formatDate, isIsoDate, todayIso } from "@/lib/dates";
import { StatementResult, StatementRows } from "@/components/statement";
import { Amount, Badge, btn, Card, ExportLink, input, label, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Balance sheet" };

export default async function BalanceSheetPage({ searchParams }: PageProps<"/reports/balance-sheet">) {
  const { db, company, companyId } = await ledgerContext();
  const sp = await searchParams;
  const asOf = typeof sp.asOf === "string" && isIsoDate(sp.asOf) ? sp.asOf : todayIso();
  const bs = await balanceSheet(db, companyId, { asOf });
  const year = asOf.slice(0, 4);
  const href = (id: number) => `/accounts/${id}?to=${asOf}`;

  return (
    <>
      <PageHeader
        title="Balance sheet"
        subtitle={`${company.name} · as of ${formatDate(asOf)} · ${company.baseCurrency}`}
        actions={
          <>
            {bs.balanced ? <Badge tone="green">Balanced</Badge> : <Badge tone="red">Does not balance</Badge>}
            <ExportLink href={`/export/balance-sheet?asOf=${asOf}`} />
          </>
        }
      />
      <form className="mb-4 flex flex-wrap items-end gap-3" method="get">
        <div>
          <label className={label} htmlFor="asOf">As of</label>
          <input id="asOf" name="asOf" type="date" defaultValue={asOf} className={input} />
        </div>
        <button type="submit" className={btn.secondary}>
          Update
        </button>
      </form>
      <Card>
        <table className="w-full">
          <thead className="border-b border-neutral-200">
            <tr>
              <th className={th}>Account</th>
              <th className={`${thRight} w-40`}>{formatDate(asOf)}</th>
            </tr>
          </thead>
          <StatementRows section={bs.assets} href={href} />
          <StatementRows section={bs.liabilities} href={href} />
          <StatementRows section={bs.equity} href={href} totalLabel="Total equity accounts" />
          <tbody>
            <tr>
              <td className={`${td} pl-8`}>Retained earnings from years before {year}</td>
              <td className={tdRight}>
                <Amount value={bs.priorYearsEarnings} />
              </td>
            </tr>
            <tr>
              <td className={`${td} pl-8`}>Current year earnings ({year} to date)</td>
              <td className={tdRight}>
                <Amount value={bs.currentYearEarnings} />
              </td>
            </tr>
            <tr className="font-semibold">
              <td className={td}>Total equity</td>
              <td className={`${tdRight} border-t border-neutral-300`}>
                <Amount value={bs.totalEquity} />
              </td>
            </tr>
          </tbody>
          <StatementResult label="Total liabilities and equity" amount={bs.totalLiabilitiesAndEquity} double />
        </table>
      </Card>
      <p className="mt-3 text-xs text-neutral-500">
        Profit isn&apos;t moved by closing entries: earlier years&apos; profit shows as retained earnings and this
        year&apos;s as current year earnings.
      </p>
    </>
  );
}
