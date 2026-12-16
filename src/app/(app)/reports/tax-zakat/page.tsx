import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { formatDate, todayIso } from "@/lib/dates";
import { getTaxEstimate } from "@/lib/tax-estimate";
import { btn, input, label, PageHeader } from "@/components/ui";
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
      <div className="mb-4 max-w-4xl rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <p>
          <strong>An estimate only.</strong> It is a calculator for a sole proprietor: it posts nothing and changes no report.
          For the real figures, use the tax authority&apos;s own return.
        </p>
        <p className="mt-1">
          The reliefs and their limits are the ones in the workbook this was taken from, which does not say which year of
          assessment they are for. Check them against the current list before relying on the result.
        </p>
      </div>
      <form className="mb-4 flex flex-wrap items-end gap-3" method="get">
        <div>
          <label className={label} htmlFor="year">Year</label>
          <input id="year" name="year" type="number" min={1900} max={9999} defaultValue={year} className={`${input} w-28`} />
        </div>
        <button type="submit" className={btn.secondary}>
          Update
        </button>
        <p className="pb-2 text-sm text-neutral-500">
          The profit is the year&apos;s{" "}
          <Link href={`/reports/profit-and-loss?from=${year}-01-01&to=${year}-12-31`} className="underline">
            profit &amp; loss
          </Link>
          {estimate.saved && estimate.updatedAt
            ? ` · saved ${formatDate(estimate.updatedAt.toISOString().slice(0, 10))}${estimate.updatedByName ? ` by ${estimate.updatedByName}` : ""}`
            : " · nothing saved for this year yet"}
          .
        </p>
      </form>
      <div className="max-w-4xl">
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
