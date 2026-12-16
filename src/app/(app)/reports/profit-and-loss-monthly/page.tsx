import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { profitAndLossByMonth, type MonthlyResult, type MonthlySection } from "@/lib/ledger";
import { todayIso } from "@/lib/dates";
import { Amount, btn, Card, ExportLink, input, label, PageHeader } from "@/components/ui";

export const metadata = { title: "Profit & loss by month" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Fourteen columns: tighter cells than the other statements, and the card scrolls sideways on a narrow screen.
const head = "px-3 py-2.5 text-right text-xs font-medium text-neutral-500";
const cell = "whitespace-nowrap px-3 py-2 text-right text-sm tabular-nums text-neutral-900";
const name = "px-4 py-2 text-sm text-neutral-700";

function Figures({ months, total, className = "" }: { months: string[]; total: string; className?: string }) {
  return (
    <>
      {months.map((m, i) => (
        <td key={i} className={`${cell} ${className}`}>
          <Amount value={m} blankZero />
        </td>
      ))}
      <td className={`${cell} ${className} border-l border-neutral-200 font-medium`}>
        <Amount value={total} />
      </td>
    </>
  );
}

function SectionRows({ section, href }: { section: MonthlySection; href: (accountId: number) => string }) {
  return (
    <tbody className="border-t border-neutral-200">
      <tr className="bg-neutral-50">
        <td className={`${name} font-semibold text-neutral-900`} colSpan={14}>
          {section.title}
        </td>
      </tr>
      {section.groups.length === 0 && (
        <tr>
          <td className={`${name} pl-8 text-neutral-400`} colSpan={14}>
            Nothing in this year
          </td>
        </tr>
      )}
      {section.groups.map((g) => {
        // A lone group (everything under the "Income" header) needs no heading of its own.
        const heading = section.groups.length === 1 ? null : g.name;
        return (
          <GroupRows key={g.headerId ?? "none"} heading={heading} group={g} href={href} />
        );
      })}
      <tr className="font-semibold">
        <td className={name}>Total {section.title.toLowerCase()}</td>
        <Figures months={section.months} total={section.total} className="border-t border-neutral-300" />
      </tr>
    </tbody>
  );
}

function GroupRows({
  heading,
  group,
  href,
}: {
  heading: string | null;
  group: MonthlySection["groups"][number];
  href: (accountId: number) => string;
}) {
  return (
    <>
      {heading && (
        <tr>
          <td className={`${name} pl-8 font-medium text-neutral-600`} colSpan={14}>
            {heading}
          </td>
        </tr>
      )}
      {group.lines.map((l) => (
        <tr key={l.accountId} className="hover:bg-neutral-50">
          <td className={`${name} ${heading ? "pl-12" : "pl-8"} whitespace-nowrap`}>
            <Link href={href(l.accountId)} className="hover:underline">
              <span className="mr-2 tabular-nums text-neutral-400">{l.code}</span>
              {l.name}
            </Link>
          </td>
          <Figures months={l.months} total={l.total} />
        </tr>
      ))}
      {heading && group.lines.length > 1 && (
        <tr>
          <td className={`${name} pl-8 text-neutral-500`}>Total {heading.toLowerCase()}</td>
          <Figures months={group.months} total={group.total} className="text-neutral-600" />
        </tr>
      )}
    </>
  );
}

function ResultRow({ label: text, result, double = false }: { label: string; result: MonthlyResult; double?: boolean }) {
  return (
    <tbody>
      <tr className="border-t-2 border-neutral-300 bg-neutral-50 font-semibold text-neutral-900">
        <td className={name}>{text}</td>
        <Figures
          months={result.months}
          total={result.total}
          className={double ? "border-b-4 border-double border-neutral-400" : ""}
        />
      </tr>
    </tbody>
  );
}

export default async function ProfitAndLossByMonthPage({ searchParams }: PageProps<"/reports/profit-and-loss-monthly">) {
  const { db, company, companyId } = await ledgerContext();
  const sp = await searchParams;
  const typed = typeof sp.year === "string" ? Number(sp.year) : NaN;
  const year = Number.isInteger(typed) && typed >= 1900 && typed <= 9999 ? typed : Number(todayIso().slice(0, 4));
  const pl = await profitAndLossByMonth(db, companyId, { year });
  const href = (id: number) => `/accounts/${id}?from=${year}-01-01&to=${year}-12-31`;

  return (
    <>
      <PageHeader
        back={{ href: "/reports/profit-and-loss", label: "Profit & loss" }}
        title="Profit & loss by month"
        subtitle={`${company.name} · ${year} · ${company.baseCurrency}`}
        actions={<ExportLink href={`/export/profit-and-loss-monthly?year=${year}`} />}
      />
      <form className="mb-4 flex flex-wrap items-end gap-3" method="get">
        <div>
          <label className={label} htmlFor="year">Year</label>
          <input id="year" name="year" type="number" min={1900} max={9999} defaultValue={year} className={`${input} w-28`} />
        </div>
        <button type="submit" className={btn.secondary}>
          Update
        </button>
      </form>
      <Card>
        <table className="w-full">
          <thead className="border-b border-neutral-200">
            <tr>
              <th className="px-4 py-2.5 text-left text-xs font-medium text-neutral-500">Account</th>
              {MONTHS.map((m) => (
                <th key={m} className={head}>
                  {m}
                </th>
              ))}
              <th className={`${head} border-l border-neutral-200`}>Total</th>
            </tr>
          </thead>
          <SectionRows section={pl.income} href={href} />
          {pl.grossProfit && (
            <>
              <SectionRows section={pl.costOfSales} href={href} />
              <ResultRow label="Gross profit" result={pl.grossProfit} />
            </>
          )}
          <SectionRows section={pl.expenses} href={href} />
          <ResultRow label={`Net ${pl.netProfit.total.startsWith("-") ? "loss" : "profit"}`} result={pl.netProfit} double />
        </table>
      </Card>
    </>
  );
}
