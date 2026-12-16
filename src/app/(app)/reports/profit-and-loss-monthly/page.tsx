import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { profitAndLossByMonth, type MonthlyResult, type MonthlySection } from "@/lib/ledger";
import { todayIso } from "@/lib/dates";
import { FilterForm } from "@/components/filter-form";
import {
  Amount,
  BoxTitle,
  Card,
  ExportLink,
  input,
  label,
  PageHeader,
  rowClickable,
  rowGroup,
  rowLink,
  rowSubtotal,
  rowTotal,
  TableScroll,
} from "@/components/ui";

export const metadata = { title: "Profit & loss by month" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Fourteen columns: tighter cells than the other statements, and the card scrolls sideways on a narrow screen.
const head = "whitespace-nowrap px-3 py-2 text-right text-[13px] font-medium text-slate-600 tabular-nums";
const cell = "whitespace-nowrap px-3 py-3 text-right text-[13px] tabular-nums text-slate-900";
const name = "whitespace-nowrap px-4 py-3 text-[13px] text-slate-900";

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
    <tbody className="divide-y divide-slate-200 border-t border-slate-200">
      <tr className={rowGroup}>
        <td className={name} colSpan={14}>
          {section.title}
        </td>
      </tr>
      {section.groups.length === 0 && (
        <tr>
          <td className={`${name} pl-8 text-slate-600`} colSpan={14}>
            Nothing in this year
          </td>
        </tr>
      )}
      {section.groups.map((g) => {
        // A lone group (everything under the "Income" header) needs no heading of its own.
        const heading = section.groups.length === 1 ? null : g.name;
        return <GroupRows key={g.headerId ?? "none"} heading={heading} group={g} href={href} />;
      })}
      <tr className={rowSubtotal}>
        <td className={name}>Total {section.title.toLowerCase()}</td>
        <Figures months={section.months} total={section.total} />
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
        <tr key={l.accountId} className={rowClickable}>
          <td className={`${name} ${heading ? "pl-12" : "pl-8"} whitespace-nowrap`}>
            <Link href={href(l.accountId)} className={`hover:underline ${rowLink}`}>
              <span className="tabular-nums text-slate-600">{l.code}</span> · {l.name}
            </Link>
          </td>
          <Figures months={l.months} total={l.total} />
        </tr>
      ))}
      {heading && group.lines.length > 1 && (
        <tr>
          <td className={`${name} pl-8 text-slate-600`}>Total {heading.toLowerCase()}</td>
          <Figures months={group.months} total={group.total} className="text-slate-600" />
        </tr>
      )}
    </>
  );
}

function ResultRow({
  label: text,
  result,
  double = false,
}: {
  label: string;
  result: MonthlyResult;
  double?: boolean;
}) {
  return (
    <tbody>
      <tr className={rowTotal}>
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

export default async function ProfitAndLossByMonthPage({
  searchParams,
}: PageProps<"/reports/profit-and-loss-monthly">) {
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
      <FilterForm stretch action="/reports/profit-and-loss-monthly">
        <div>
          <label className={label} htmlFor="year">Year</label>
          <input
            id="year"
            name="year"
            type="number"
            min={1900}
            max={9999}
            defaultValue={year}
            className={`${input} w-28`}
          />
        </div>
      </FilterForm>
      <BoxTitle>Income and expenses by month</BoxTitle>
      <Card>
        <TableScroll>
          <table className="w-full">
            <caption className="sr-only">Profit and loss by month</caption>
            <thead>
              <tr>
                <th className="whitespace-nowrap px-4 py-2 text-left text-[13px] font-medium text-slate-600">
                  Account
                </th>
                {MONTHS.map((m) => (
                  <th key={m} className={head}>
                    {m}
                  </th>
                ))}
                <th className={`${head} border-l border-slate-200`}>Total</th>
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
            <ResultRow
              label={`Net ${pl.netProfit.total.startsWith("-") ? "loss" : "profit"}`}
              result={pl.netProfit}
              double
            />
          </table>
        </TableScroll>
      </Card>
    </>
  );
}
