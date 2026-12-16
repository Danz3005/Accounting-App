import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { profitAndLoss } from "@/lib/ledger";
import { formatDate, isIsoDate, todayIso } from "@/lib/dates";
import { StatementResult, StatementRows } from "@/components/statement";
import { btn, Card, ExportLink, input, label, PageHeader, th, thRight } from "@/components/ui";

export const metadata = { title: "Profit & loss" };

export default async function ProfitAndLossPage({ searchParams }: PageProps<"/reports/profit-and-loss">) {
  const { db, company, companyId } = await ledgerContext();
  const sp = await searchParams;
  const today = todayIso();
  let from = typeof sp.from === "string" && isIsoDate(sp.from) ? sp.from : `${today.slice(0, 4)}-01-01`;
  let to = typeof sp.to === "string" && isIsoDate(sp.to) ? sp.to : today;
  if (from > to) [from, to] = [to, from];
  const compare = sp.compare === "1";
  const pl = await profitAndLoss(db, companyId, { from, to, compare });
  const query = new URLSearchParams({ from, to, ...(compare ? { compare: "1" } : {}) }).toString();
  const href = (id: number) => `/accounts/${id}?from=${from}&to=${to}`;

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
      <form className="mb-4 flex flex-wrap items-end gap-3" method="get">
        <div>
          <label className={label} htmlFor="from">From</label>
          <input id="from" name="from" type="date" defaultValue={from} className={input} />
        </div>
        <div>
          <label className={label} htmlFor="to">To</label>
          <input id="to" name="to" type="date" defaultValue={to} className={input} />
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm text-neutral-700">
          <input type="checkbox" name="compare" value="1" defaultChecked={compare} /> Compare with previous period
        </label>
        <button type="submit" className={btn.secondary}>
          Update
        </button>
      </form>
      <Card>
        <table className="w-full">
          <thead className="border-b border-neutral-200">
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
            label={`Net ${pl.netProfit.amount.startsWith("-") ? "loss" : "profit"}`}
            amount={pl.netProfit.amount}
            compare={compare ? pl.netProfit.compare : undefined}
            double
          />
        </table>
      </Card>
    </>
  );
}
