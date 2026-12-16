import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { formatDate, isIsoDate, todayIso } from "@/lib/dates";
import { money } from "@/lib/money";
import { formatTaxRate, listTaxTransactions, taxReport, type TaxReportSection } from "@/lib/tax";
import { StatementResult } from "@/components/statement";
import { Amount, btn, Card, EmptyState, input, label, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Tax report" };

/** How many documents the page lists; the CSV has them all. */
const DETAIL_LIMIT = 500;

function SectionRows({ title, section, empty }: { title: string; section: TaxReportSection; empty: string }) {
  return (
    <tbody className="border-t border-neutral-200">
      <tr className="bg-neutral-50">
        <td className={`${td} font-semibold text-neutral-900`} colSpan={4}>
          {title}
        </td>
      </tr>
      {section.rows.length === 0 && (
        <tr>
          <td className={`${td} pl-8 text-neutral-400`} colSpan={4}>
            {empty}
          </td>
        </tr>
      )}
      {section.rows.map((r) => (
        <tr key={`${r.taxCodeId ?? "none"}-${r.rate}`} className="hover:bg-neutral-50">
          <td className={`${td} pl-8`}>
            {r.code && <span className="mr-2 font-medium text-neutral-900">{r.code}</span>}
            <span className={r.code ? "" : "text-neutral-500"}>{r.name}</span>
          </td>
          <td className={`${tdRight} tabular-nums text-neutral-600`}>{formatTaxRate(r.rate)}</td>
          <td className={tdRight}>
            <Amount value={r.net} />
          </td>
          <td className={tdRight}>
            <Amount value={r.tax} />
          </td>
        </tr>
      ))}
      <tr className="font-semibold">
        <td className={td} colSpan={2}>
          Total {title.toLowerCase()}
        </td>
        <td className={`${tdRight} border-t border-neutral-300`}>
          <Amount value={section.net} />
        </td>
        <td className={`${tdRight} border-t border-neutral-300`}>
          <Amount value={section.tax} />
        </td>
      </tr>
    </tbody>
  );
}

export default async function TaxReportPage({ searchParams }: PageProps<"/reports/tax">) {
  const { db, company, companyId } = await ledgerContext();
  const sp = await searchParams;
  const today = todayIso();
  let from = typeof sp.from === "string" && isIsoDate(sp.from) ? sp.from : `${today.slice(0, 4)}-01-01`;
  let to = typeof sp.to === "string" && isIsoDate(sp.to) ? sp.to : today;
  if (from > to) [from, to] = [to, from];
  const [report, transactions] = await Promise.all([
    taxReport(db, companyId, { from, to }),
    listTaxTransactions(db, companyId, { from, to, limit: DETAIL_LIMIT + 1 }),
  ]);
  const query = new URLSearchParams({ from, to }).toString();
  const refund = money(report.netTax).isNegative();
  const shown = transactions.slice(0, DETAIL_LIMIT);

  return (
    <>
      <PageHeader
        title="Tax report"
        subtitle={`${company.name} · ${formatDate(from)} to ${formatDate(to)} · ${company.baseCurrency}`}
        actions={
          <>
            <a href={`/export/tax-transactions?${query}`} className={btn.secondary} download>
              Export documents
            </a>
            <a href={`/export/tax-report?${query}`} className={btn.secondary} download>
              Export CSV
            </a>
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
        <button type="submit" className={btn.secondary}>
          Update
        </button>
      </form>

      <div className="space-y-6">
        <Card>
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Tax code</th>
                <th className={`${thRight} w-24`}>Rate</th>
                <th className={`${thRight} w-40`}>Net amount</th>
                <th className={`${thRight} w-40`}>Tax</th>
              </tr>
            </thead>
            <SectionRows title="Sales" section={report.sales} empty="No invoices or credit notes in this period" />
            <SectionRows title="Purchases" section={report.purchases} empty="No bills in this period" />
            <tbody>
              <tr className="border-t-2 border-neutral-300 bg-neutral-50 font-semibold text-neutral-900">
                <td className={td} colSpan={3}>
                  {refund ? "Net tax to reclaim" : "Net tax to pay"}
                  <span className="ml-2 font-normal text-neutral-500">tax on sales less tax on purchases</span>
                </td>
                <td className={`${tdRight} border-b-4 border-double border-neutral-400`}>
                  <Amount value={money(report.netTax).abs().toFixed(4)} />
                </td>
              </tr>
            </tbody>
          </table>
        </Card>

        {report.accounts.length > 0 && (
          <Card>
            <div className="border-b border-neutral-200 px-4 py-3">
              <div className="text-sm font-semibold">Tax account</div>
              <p className="mt-1 text-sm text-neutral-500">
                What the books say is owed on{" "}
                {report.accounts.map((a, i) => (
                  <span key={a.id}>
                    {i > 0 && ", "}
                    <Link href={`/accounts/${a.id}?from=${from}&to=${to}`} className="underline">
                      {a.code} {a.name}
                    </Link>
                  </span>
                ))}
                . A negative balance is tax to reclaim.
              </p>
            </div>
            <table className="w-full">
              <tbody className="divide-y divide-neutral-100">
                <tr>
                  <td className={td}>Balance before {formatDate(from)}</td>
                  <td className={`${tdRight} w-40`}>
                    <Amount value={report.opening} />
                  </td>
                </tr>
                <tr>
                  <td className={td}>Net tax for the period</td>
                  <td className={tdRight}>
                    <Amount value={report.netTax} />
                  </td>
                </tr>
                <tr>
                  <td className={td}>
                    Other entries
                    <span className="ml-2 text-neutral-500">payments to the tax office and manual journal entries</span>
                  </td>
                  <td className={tdRight}>
                    <Amount value={report.other} />
                  </td>
                </tr>
              </tbody>
              <StatementResult label={`Balance on ${formatDate(to)}`} amount={report.closing} double />
              {!report.reconciles && (
                <tbody>
                  <tr>
                    <td className={`${td} text-red-700`} colSpan={2}>
                      The report differs from the tax account by <Amount value={report.difference} />. This should never
                      happen; please report it.
                    </td>
                  </tr>
                </tbody>
              )}
            </table>
          </Card>
        )}

        <Card>
          <div className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">Documents</div>
          {/* An invoice voided in the same period nets to zero above, but both of its rows belong here. */}
          {shown.length === 0 ? (
            <EmptyState title="Nothing in this period">
              Issued invoices, credit notes and posted bills dated in the period show here.
            </EmptyState>
          ) : (
            <>
              <table className="w-full">
                <thead className="border-b border-neutral-200">
                  <tr>
                    <th className={th}>Date</th>
                    <th className={th}>Document</th>
                    <th className={th}>Customer / supplier</th>
                    <th className={th}>Tax code</th>
                    <th className={thRight}>Net amount</th>
                    <th className={thRight}>Tax</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {shown.map((t) => (
                    <tr key={t.id} className="hover:bg-neutral-50">
                      <td className={`${td} whitespace-nowrap`}>{formatDate(t.date)}</td>
                      <td className={td}>
                        <Link href={t.href} className="font-medium text-navy-800 hover:underline">
                          {t.document}
                        </Link>
                        {t.isVoid && <span className="ml-2 text-xs text-neutral-500">void</span>}
                      </td>
                      <td className={td}>{t.party}</td>
                      <td className={td}>
                        {t.code ?? <span className="text-neutral-500">{t.name}</span>}
                        {t.code && <span className="ml-2 text-xs text-neutral-500">{formatTaxRate(t.rate)}</span>}
                      </td>
                      <td className={tdRight}>
                        <Amount value={t.net} />
                      </td>
                      <td className={tdRight}>
                        <Amount value={t.tax} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {transactions.length > DETAIL_LIMIT && (
                <p className="border-t border-neutral-200 px-4 py-3 text-sm text-neutral-500">
                  Showing the first {DETAIL_LIMIT} rows. Export documents for all of them.
                </p>
              )}
            </>
          )}
        </Card>
      </div>
    </>
  );
}
