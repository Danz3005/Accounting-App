import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { previousPeriod, profitAndLoss } from "@/lib/ledger";
import { money, toDbAmount } from "@/lib/money";
import { PeriodStat, StatStrip } from "@/components/stats";
import { formatDate, isIsoDate, todayIso } from "@/lib/dates";
import { StatementResult, StatementRows } from "@/components/statement";
import { FilterForm } from "@/components/filter-form";
import { btn, Card, checkboxLabel, ExportLink, input, label, PageHeader, th, thRight, BoxTitle } from "@/components/ui";

export const metadata = { title: "Profit & loss" };

export default async function ProfitAndLossPage({ searchParams }: PageProps<"/reports/profit-and-loss">) {
  const { db, company, companyId } = await ledgerContext();
  const sp = await searchParams;
  const today = todayIso();
  let from = typeof sp.from === "string" && isIsoDate(sp.from) ? sp.from : `${today.slice(0, 4)}-01-01`;
  let to = typeof sp.to === "string" && isIsoDate(sp.to) ? sp.to : today;
  if (from > to) [from, to] = [to, from];
  const compare = sp.compare === "1";
  // The stat cards always compare with the previous period, whether or not the table shows it.
  const [pl, prior] = await Promise.all([
    profitAndLoss(db, companyId, { from, to, compare }),
    profitAndLoss(db, companyId, previousPeriod(from, to)),
  ]);
  const query = new URLSearchParams({ from, to, ...(compare ? { compare: "1" } : {}) }).toString();
  const href = (id: number) => `/accounts/${id}?from=${from}&to=${to}`;
  const netLabel = `Net ${pl.netProfit.amount.startsWith("-") ? "loss" : "profit"}`;
  const period = `${formatDate(from)} – ${formatDate(to)}`;

  return (
    <>
      <PageHeader
        title="Profit & loss"
        subtitle={`${company.name} · ${formatDate(from)} to ${formatDate(to)} · ${company.baseCurrency}`}
        actions={
          <>
            <Link href={`/reports/profit-and-loss-monthly?year=${to.slice(0, 4)}`} className={btn.secondary}>
              By month
            </Link>
            <ExportLink href={`/export/profit-and-loss?${query}`} />
          </>
        }
      />
      <FilterForm stretch action="/reports/profit-and-loss">
        <div>
          <label className={label} htmlFor="from">From</label>
          <input id="from" name="from" type="date" defaultValue={from} className={input} />
        </div>
        <div>
          <label className={label} htmlFor="to">To</label>
          <input id="to" name="to" type="date" defaultValue={to} className={input} />
        </div>
        <label className={checkboxLabel}>
          <input type="checkbox" name="compare" value="1" defaultChecked={compare} /> Compare with previous period
        </label>
      </FilterForm>
      <StatStrip even>
        <PeriodStat title="Total income" period={period} now={pl.income.total} before={prior.income.total} />
        {pl.grossProfit && (
          <PeriodStat
            title="Gross profit"
            period={period}
            now={pl.grossProfit.amount}
            before={toDbAmount(money(prior.income.total).minus(prior.costOfSales.total))}
          />
        )}
        <PeriodStat title="Total expenses" period={period} now={pl.expenses.total} before={prior.expenses.total} />
        <PeriodStat title={netLabel} period={period} now={pl.netProfit.amount} before={prior.netProfit.amount} />
      </StatStrip>
      <BoxTitle>Income and expenses</BoxTitle>
      <Card className="overflow-x-auto">
        <table className="w-full min-w-[480px]">
          <caption className="sr-only">Profit and loss statement</caption>
          <thead>
            <tr>
              <th className={th}>Account</th>
              <th className={`${thRight} w-40`}>
                {formatDate(from)} – {formatDate(to)}
              </th>
              {pl.compare && (
                <th className={`${thRight} w-40`}>
                  {formatDate(pl.compare.from)} – {formatDate(pl.compare.to)}
                </th>
              )}
            </tr>
          </thead>
          <StatementRows section={pl.income} href={href} compare={compare} />
          {pl.grossProfit && (
            <>
              <StatementRows section={pl.costOfSales} href={href} compare={compare} />
              <StatementResult
                label="Gross profit"
                amount={pl.grossProfit.amount}
                compare={compare ? pl.grossProfit.compare : undefined}
              />
            </>
          )}
          <StatementRows section={pl.expenses} href={href} compare={compare} />
          <StatementResult
            label={netLabel}
            amount={pl.netProfit.amount}
            compare={compare ? pl.netProfit.compare : undefined}
            double
          />
        </table>
      </Card>
    </>
  );
}
