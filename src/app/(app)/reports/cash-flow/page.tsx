import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { cashFlow, previousPeriod, type CashFlowSection } from "@/lib/ledger";
import { PeriodStat, StatStrip } from "@/components/stats";
import { formatDate, isIsoDate, todayIso } from "@/lib/dates";
import { StatementResult } from "@/components/statement";
import { FilterForm } from "@/components/filter-form";
import { Amount, btn, Card, checkboxLabel, EmptyState, ExportLink, input, label, PageHeader, rowGroup, rowSubtotal, td, tdRight, th, thRight, rowClickable, rowLink, BoxTitle } from "@/components/ui";

export const metadata = { title: "Cash flow" };

export default async function CashFlowPage({ searchParams }: PageProps<"/reports/cash-flow">) {
  const { db, company, companyId, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const today = todayIso();
  let from = typeof sp.from === "string" && isIsoDate(sp.from) ? sp.from : `${today.slice(0, 4)}-01-01`;
  let to = typeof sp.to === "string" && isIsoDate(sp.to) ? sp.to : today;
  if (from > to) [from, to] = [to, from];
  const compare = sp.compare === "1";
  // The stat cards always compare with the previous period, whether or not the table shows it.
  const [cf, prior] = await Promise.all([
    cashFlow(db, companyId, { from, to, compare }),
    cashFlow(db, companyId, previousPeriod(from, to)),
  ]);
  const period = `${formatDate(from)} – ${formatDate(to)}`;
  const query = new URLSearchParams({ from, to, ...(compare ? { compare: "1" } : {}) }).toString();
  const href = (id: number) => `/accounts/${id}?from=${from}&to=${to}`;
  const cols = compare ? 3 : 2;

  return (
    <>
      <PageHeader
        title="Cash flow"
        subtitle={`${company.name} · ${formatDate(from)} to ${formatDate(to)} · ${company.baseCurrency}`}
        actions={<ExportLink href={`/export/cash-flow?${query}`} />}
      />
      <FilterForm stretch action="/reports/cash-flow">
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

      {cf.cashAccounts.length === 0 ? (
        <Card>
          <EmptyState title="No cash accounts yet">
            <p>
              The cash flow statement explains the change in your cash and bank accounts. Tick &quot;Counts as cash&quot; on
              those accounts first.
            </p>
            {canWrite && (
              <Link href="/accounts" className={`${btn.secondary} mt-4`}>
                Chart of accounts
              </Link>
            )}
          </EmptyState>
        </Card>
      ) : (
        <>
          <StatStrip even>
            <PeriodStat title="Net cash from operating" period={period} now={cf.operating.total} before={prior.operating.total} />
            <PeriodStat title="Net cash from investing" period={period} now={cf.investing.total} before={prior.investing.total} />
            <PeriodStat title="Net cash from financing" period={period} now={cf.financing.total} before={prior.financing.total} />
            <PeriodStat
              title="Cash at the end"
              period={`On ${formatDate(to)}`}
              now={cf.closingCash.amount}
              before={prior.closingCash.amount}
              against="the end of the previous period"
            />
          </StatStrip>
          <BoxTitle>Cash movements</BoxTitle>
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[480px]">
              <caption className="sr-only">Cash flow statement</caption>
              <thead>
                <tr>
                  <th className={th}>
                    <span className="sr-only">Line</span>
                  </th>
                  <th className={`${thRight} w-40`}>
                    {formatDate(from)} – {formatDate(to)}
                  </th>
                  {cf.compare && (
                    <th className={`${thRight} w-40`}>
                      {formatDate(cf.compare.from)} – {formatDate(cf.compare.to)}
                    </th>
                  )}
                </tr>
              </thead>
              <SectionRows
                section={cf.operating}
                href={href}
                compare={compare}
                first={{
                  label: `Net ${cf.netProfit.amount.startsWith("-") ? "loss" : "profit"}`,
                  amount: cf.netProfit.amount,
                  compare: cf.netProfit.compare,
                  href: `/reports/profit-and-loss?${query}`,
                }}
                adjustmentsLabel="Adjustments to get from profit to cash"
              />
              <SectionRows section={cf.investing} href={href} compare={compare} />
              <SectionRows section={cf.financing} href={href} compare={compare} />
              <StatementResult
                label={`Net ${cf.netChange.amount.startsWith("-") ? "decrease" : "increase"} in cash`}
                amount={cf.netChange.amount}
                compare={compare ? cf.netChange.compare : undefined}
              />
              <tbody className="divide-y divide-slate-200">
                <tr>
                  <td className={td}>Cash at the start</td>
                  <td className={tdRight}>
                    <Amount value={cf.openingCash.amount} />
                  </td>
                  {compare && (
                    <td className={`${tdRight} text-slate-600`}>
                      <Amount value={cf.openingCash.compare ?? "0"} />
                    </td>
                  )}
                </tr>
              </tbody>
              <StatementResult
                label="Cash at the end"
                amount={cf.closingCash.amount}
                compare={compare ? cf.closingCash.compare : undefined}
                double
              />
              {!cf.reconciles && (
                <tbody>
                  <tr>
                    <td className={`${td} text-red-700`} colSpan={cols}>
                      The statement does not tie to the cash balances. This should never happen; please report it.
                    </td>
                  </tr>
                </tbody>
              )}
            </table>
          </Card>

          <Card className="mt-5 max-w-2xl overflow-x-auto">
            <h2 className="px-4 pt-4 pb-2 text-[15px] font-semibold">Cash and bank accounts</h2>
            <table className="w-full">
              <thead>
                <tr>
                  <th className={th}>Account</th>
                  <th className={thRight}>At the start</th>
                  <th className={thRight}>At the end</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {cf.cashAccounts.map((a) => (
                  <tr key={a.accountId} className={rowClickable}>
                    <td className={td}>
                      <Link href={href(a.accountId)} className={`hover:underline ${rowLink}`}>
                        <span className="tabular-nums text-slate-600">{a.code}</span> · {a.name}
                      </Link>
                    </td>
                    <td className={tdRight}>
                      <Amount value={a.opening} />
                    </td>
                    <td className={tdRight}>
                      <Amount value={a.closing} />
                    </td>
                  </tr>
                ))}
                <tr className={rowSubtotal}>
                  <td className={td}>Total cash</td>
                  <td className={tdRight}>
                    <Amount value={cf.openingCash.amount} />
                  </td>
                  <td className={tdRight}>
                    <Amount value={cf.closingCash.amount} />
                  </td>
                </tr>
              </tbody>
            </table>
            {cf.reconciles && (
              <p className="border-t border-neutral-200 px-4 py-2.5 text-sm text-emerald-700">
                The statement ties to the change in these balances.
              </p>
            )}
          </Card>
          <p className="mt-4 max-w-3xl text-[13px] text-slate-600">
            Indirect method: net profit, adjusted for the change in every other balance sheet account. Each account sits under
            operating, investing or financing; change that on the account&apos;s page. Amounts in brackets reduce cash.
          </p>
        </>
      )}
    </>
  );
}

function SectionRows({
  section,
  href,
  compare,
  first,
  adjustmentsLabel,
}: {
  section: CashFlowSection;
  href: (accountId: number) => string;
  compare: boolean;
  /** Net profit, the first line of operating activities. */
  first?: { label: string; amount: string; compare: string | null; href: string };
  adjustmentsLabel?: string;
}) {
  const cols = compare ? 3 : 2;
  return (
    <tbody className="divide-y divide-slate-200 border-t border-slate-200">
      <tr className={rowGroup}>
        <td className={td} colSpan={cols}>
          {section.title}
        </td>
      </tr>
      {first && (
        <tr className={rowClickable}>
          <td className={`${td} pl-8 font-medium text-slate-900`}>
            <Link href={first.href} className={`hover:underline ${rowLink}`}>
              {first.label}
            </Link>
          </td>
          <td className={tdRight}>
            <Amount value={first.amount} />
          </td>
          {compare && (
            <td className={`${tdRight} text-slate-600`}>
              <Amount value={first.compare ?? "0"} />
            </td>
          )}
        </tr>
      )}
      {first && adjustmentsLabel && section.lines.length > 0 && (
        <tr>
          <td className={`${td} pl-8 text-slate-600`} colSpan={cols}>
            {adjustmentsLabel}
          </td>
        </tr>
      )}
      {!first && section.lines.length === 0 && (
        <tr>
          <td className={`${td} pl-8 text-slate-600`} colSpan={cols}>
            Nothing in this period
          </td>
        </tr>
      )}
      {section.lines.map((l) => (
        <tr key={l.accountId} className={rowClickable}>
          <td className={`${td} ${first ? "pl-12" : "pl-8"}`}>
            <Link href={href(l.accountId)} className={`hover:underline ${rowLink}`}>
              {l.label}
            </Link>
          </td>
          <td className={tdRight}>
            <Amount value={l.amount} />
          </td>
          {compare && (
            <td className={`${tdRight} text-slate-600`}>
              <Amount value={l.compare ?? "0"} />
            </td>
          )}
        </tr>
      ))}
      <tr className={rowSubtotal}>
        <td className={td}>Net cash from {section.title.toLowerCase()}</td>
        <td className={tdRight}>
          <Amount value={section.total} />
        </td>
        {compare && (
          <td className={`${tdRight} text-slate-600`}>
            <Amount value={section.compareTotal ?? "0"} />
          </td>
        )}
      </tr>
    </tbody>
  );
}
