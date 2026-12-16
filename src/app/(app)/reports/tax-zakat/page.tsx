import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { formatDate, todayIso } from "@/lib/dates";
import { getTaxEstimate } from "@/lib/tax-estimate";
import { FilterForm } from "@/components/filter-form";
import { input, label, Notice, PageHeader } from "@/components/ui";
import { TaxEstimateForm } from "./estimate-form";

export const metadata = { title: "Tax & zakat estimate" };

export default async function TaxZakatEstimatePage({ searchParams }: PageProps<"/reports/tax-zakat">) {
  const { db, company, companyId, canWrite } = await ledgerContext();
  const sp = await searchParams;
  const typed = typeof sp.year === "string" ? Number(sp.year) : NaN;
  const year = Number.isInteger(typed) && typed >= 1900 && typed <= 9999 ? typed : Number(todayIso().slice(0, 4));
  const estimate = await getTaxEstimate(db, companyId, year);

  return (
    <>
      <PageHeader
        title="Tax & zakat estimate"
        subtitle={`${company.name} · year ended 31 December ${year} · ${company.baseCurrency}`}
      />
      <Notice tone="warning" className="mb-5">
        <p>
          <strong>An estimate only.</strong> It is a calculator for a sole proprietor: it posts nothing and changes no
          report. For the real figures, use the tax authority&apos;s own return.
        </p>
        <p className="mt-1">
          The reliefs and their limits are the ones in the workbook this was taken from, which does not say which year
          of assessment they are for. Check them against the current list before relying on the result.
        </p>
      </Notice>
      <FilterForm stretch
        action="/reports/tax-zakat"
        after={
          <p className="pb-2 text-sm text-slate-500">
            The profit is the year&apos;s{" "}
            <Link href={`/reports/profit-and-loss?from=${year}-01-01&to=${year}-12-31`} className="underline">
              profit &amp; loss
            </Link>
            {estimate.saved && estimate.updatedAt
              ? ` · saved ${formatDate(estimate.updatedAt.toISOString().slice(0, 10))}${estimate.updatedByName ? ` by ${estimate.updatedByName}` : ""}`
              : " · nothing saved for this year yet"}
            .
          </p>
        }
      >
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
      <div>
        {/* The key starts the form again from the saved figures when the year changes. */}
        <TaxEstimateForm
          key={year}
          year={year}
          profit={estimate.result.profit}
          initial={estimate.inputs}
          currency={company.baseCurrency}
          readOnly={!canWrite}
        />
      </div>
    </>
  );
}
