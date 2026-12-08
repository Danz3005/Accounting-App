import { BANKING_ENABLED } from "@/lib/banking/enabled";
import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { cashFlow, type CashFlowSection } from "@/lib/ledger";
import { formatDate, isIsoDate, todayIso } from "@/lib/dates";
import { StatementResult } from "@/components/statement";
import { Amount, btn, Card, EmptyState, ExportLink, input, label, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Cash flow" };

export default async function CashFlowPage({ searchParams }: PageProps<"/reports/cash-flow">) {
  const { db, company, companyId, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const today = todayIso();
  let from = typeof sp.from === "string" && isIsoDate(sp.from) ? sp.from : `${today.slice(0, 4)}-01-01`;
  let to = typeof sp.to === "string" && isIsoDate(sp.to) ? sp.to : today;
  if (from > to) [from, to] = [to, from];
  const compare = sp.compare === "1";
  const cf = await cashFlow(db, companyId, { from, to, compare });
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
      <form className="mb-4 flex flex-wrap items-end gap-3" method="get">
        <div>
          <label className={label} htmlFor="from">From</label>
          <input id="from" name="from" type="date" defaultValue={from} className={input} />
        </div>
        <div>
          <label className={label} htmlFor="to">To</label>
          <input id="to" name="to" type="date" defaultValue={to} className={input} />
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm text-slate-700">
          <input type="checkbox" name="compare" value="1" defaultChecked={compare} /> Compare with previous period
        </label>
        <button type="submit" className={btn.secondary}>
          Update
        </button>
      </form>

      {cf.cashAccounts.length === 0 ? (
        <Card>
          <EmptyState title="No bank accounts yet">
            <p>
              The cash flow statement explains the change in your cash and bank accounts.
              {BANKING_ENABLED ? " Say which accounts those are first." : " This company has none set."}
            </p>
            {canWrite && BANKING_ENABLED && (
              <Link href="/banking/new" className={`${btn.secondary} mt-4`}>
                Add bank account
              </Link>
            )}
          </EmptyState>
        </Card>
      ) : (
        <>
          <Card>
            <table className="w-full">
              <thead className="bg-slate-50">
                <tr>
                  <th className={th} />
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
              <tbody>
                <tr>
                  <td className={td}>Cash at the start</td>
                  <td className={tdRight}>
                    <Amount value={cf.openingCash.amount} />
                  </td>
                  {compare && (
                    <td className={`${tdRight} text-slate-500`}>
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
                      The statement does not tie to the bank balances. This should never happen; please report it.
                    </td>
                  </tr>
                </tbody>
              )}
            </table>
          </Card>

          <h2 className="mb-2 mt-8 text-sm font-semibold text-slate-900">Cash and bank accounts</h2>
          <Card className="max-w-2xl overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50">
                <tr>
                  <th className={th}>Account</th>
                  <th className={thRight}>At the start</th>
                  <th className={thRight}>At the end</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {cf.cashAccounts.map((a) => (
                  <tr key={a.accountId} className="hover:bg-slate-50">
                    <td className={td}>
                      <Link href={href(a.accountId)} className="hover:underline">
                        <span className="mr-2 tabular-nums text-slate-400">{a.code}</span>
                        {a.name}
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
                <tr className="font-semibold">
                  <td className={td}>Total cash</td>
                  <td className={`${tdRight} border-t border-slate-300`}>
                    <Amount value={cf.openingCash.amount} />
                  </td>
                  <td className={`${tdRight} border-t border-slate-300`}>
                    <Amount value={cf.closingCash.amount} />
                  </td>
                </tr>
              </tbody>
            </table>
            {cf.reconciles && (
              <p className="border-t border-slate-200 px-4 py-2.5 text-sm text-emerald-700">
                The statement ties to the change in these balances.
              </p>
            )}
          </Card>
          <p className="mt-4 max-w-3xl text-sm text-slate-500">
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
    <tbody className="border-t border-slate-200">
      <tr className="bg-slate-50">
        <td className={`${td} font-semibold text-slate-900`} colSpan={cols}>
          {section.title}
        </td>
      </tr>
      {first && (
        <tr className="hover:bg-slate-50">
          <td className={`${td} pl-8 font-medium text-slate-900`}>
            <Link href={first.href} className="hover:underline">
              {first.label}
            </Link>
          </td>
          <td className={tdRight}>
            <Amount value={first.amount} />
          </td>
          {compare && (
            <td className={`${tdRight} text-slate-500`}>
              <Amount value={first.compare ?? "0"} />
            </td>
          )}
        </tr>
      )}
      {first && adjustmentsLabel && section.lines.length > 0 && (
        <tr>
          <td className={`${td} pl-8 text-slate-500`} colSpan={cols}>
            {adjustmentsLabel}
          </td>
        </tr>
      )}
      {!first && section.lines.length === 0 && (
        <tr>
          <td className={`${td} pl-8 text-slate-400`} colSpan={cols}>
            Nothing in this period
          </td>
        </tr>
      )}
      {section.lines.map((l) => (
        <tr key={l.accountId} className="hover:bg-slate-50">
          <td className={`${td} ${first ? "pl-12" : "pl-8"}`}>
            <Link href={href(l.accountId)} className="hover:underline">
              {l.label}
            </Link>
          </td>
          <td className={tdRight}>
            <Amount value={l.amount} />
          </td>
          {compare && (
            <td className={`${tdRight} text-slate-500`}>
              <Amount value={l.compare ?? "0"} />
            </td>
          )}
        </tr>
      ))}
      <tr className="font-semibold">
        <td className={td}>Net cash from {section.title.toLowerCase()}</td>
        <td className={`${tdRight} border-t border-slate-300`}>
          <Amount value={section.total} />
        </td>
        {compare && (
          <td className={`${tdRight} border-t border-slate-300 text-slate-500`}>
            <Amount value={section.compareTotal ?? "0"} />
          </td>
        )}
      </tr>
    </tbody>
  );
}
