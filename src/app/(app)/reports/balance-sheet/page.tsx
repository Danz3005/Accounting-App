import { ledgerContext } from "@/lib/context";
import { balanceSheet } from "@/lib/ledger";
import { formatDate, isIsoDate, todayIso } from "@/lib/dates";
import { formatMoney, money, toDbAmount } from "@/lib/money";
import { StatementResult, StatementRows } from "@/components/statement";
import { FilterForm } from "@/components/filter-form";
import {
  Amount,
  BalancedPill,
  Card,
  ExportLink,
  input,
  label,
  PageHeader,
  rowSubtotal,
  td,
  tdRight,
  th,
  thRight,
} from "@/components/ui";

export const metadata = { title: "Balance sheet" };

export default async function BalanceSheetPage({ searchParams }: PageProps<"/reports/balance-sheet">) {
  const { db, company, companyId } = await ledgerContext();
  const sp = await searchParams;
  const asOf = typeof sp.asOf === "string" && isIsoDate(sp.asOf) ? sp.asOf : todayIso();
  const bs = await balanceSheet(db, companyId, { asOf });
  const year = asOf.slice(0, 4);
  const href = (id: number) => `/accounts/${id}?to=${asOf}`;
  const difference = toDbAmount(money(bs.assets.total).minus(bs.totalLiabilitiesAndEquity).abs());

  const head = (
    <thead>
      <tr>
        <th className={th}>Account</th>
        <th className={`${thRight} w-36`}>{formatDate(asOf)}</th>
      </tr>
    </thead>
  );

  return (
    <>
      <PageHeader
        title="Balance sheet"
        subtitle={`What the business owns and owes · as of ${formatDate(asOf)} · ${company.baseCurrency}`}
        actions={<ExportLink href={`/export/balance-sheet?asOf=${asOf}`} />}
      />
      <FilterForm stretch action="/reports/balance-sheet">
        <div>
          <label className={label} htmlFor="asOf">
            As of
          </label>
          <input id="asOf" name="asOf" type="date" defaultValue={asOf} className={input} />
        </div>
        <span className="ml-auto pb-3">
          <BalancedPill
            balanced={bs.balanced}
            yes="Assets = Liabilities + Equity"
            no={`Out of balance by ${formatMoney(difference)}`}
          />
        </span>
      </FilterForm>
      <div className="flex flex-wrap items-start gap-4">
        <Card className="min-w-0 flex-[1_1_380px] overflow-x-auto">
          <h2 className="px-4 pt-4 pb-2 text-[15px] font-semibold">Assets</h2>
          <table className="w-full min-w-[360px]">
            <caption className="sr-only">Assets</caption>
            {head}
            <StatementRows section={bs.assets} href={href} />
          </table>
        </Card>
        <Card className="min-w-0 flex-[1_1_380px] overflow-x-auto">
          <h2 className="px-4 pt-4 pb-2 text-[15px] font-semibold">Liabilities & equity</h2>
          <table className="w-full min-w-[360px]">
            <caption className="sr-only">Liabilities and equity</caption>
            {head}
            <StatementRows section={bs.liabilities} href={href} />
            <StatementRows section={bs.equity} href={href} totalLabel="Total equity accounts" />
            <tbody className="divide-y divide-slate-200">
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
              <tr className={rowSubtotal}>
                <td className={td}>Total equity</td>
                <td className={tdRight}>
                  <Amount value={bs.totalEquity} />
                </td>
              </tr>
            </tbody>
            <StatementResult label="Total liabilities & equity" amount={bs.totalLiabilitiesAndEquity} double />
          </table>
        </Card>
      </div>
      <p className="mt-3 text-[13px] text-slate-600">
        Profit isn&apos;t moved by closing entries: earlier years&apos; profit shows as retained earnings and this
        year&apos;s as current year earnings.
      </p>
    </>
  );
}
