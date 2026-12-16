import Link from "next/link";
import { multiCurrencyWriteContext } from "@/lib/context";
import { previewRevaluation } from "@/lib/currency";
import { addDays, formatDate, isIsoDate, lastDayOfMonth, todayIso } from "@/lib/dates";
import { FilterForm } from "@/components/filter-form";
import { BoxTitle, Card, EmptyState, input, label, Notice, PageHeader } from "@/components/ui";
import { PostRevaluationForm } from "../revaluation-forms";
import { RevaluationRows } from "../rows-table";

export const metadata = { title: "New revaluation" };

/** The last month end on or before today. */
function lastMonthEnd(today: string) {
  const [y, m] = today.split("-").map(Number);
  const thisEnd = lastDayOfMonth(y, m);
  if (thisEnd === today) return today;
  return m === 1 ? lastDayOfMonth(y - 1, 12) : lastDayOfMonth(y, m - 1);
}

export default async function NewRevaluationPage({ searchParams }: PageProps<"/revaluation/new">) {
  const { db, companyId, company } = await multiCurrencyWriteContext();
  const sp = await searchParams;
  const chosen = typeof sp.date === "string" && isIsoDate(sp.date) ? sp.date : null;
  let date = chosen ?? lastMonthEnd(todayIso());
  let preview = await previewRevaluation(db, companyId, date);
  // That month end is already revalued: propose today instead.
  if (!chosen && preview.blockedBy && preview.blockedBy.revaluationDate < todayIso()) {
    date = todayIso();
    preview = await previewRevaluation(db, companyId, date);
  }
  const blocked = preview.blockedBy !== null || preview.missingRates.length > 0 || preview.nothingToPost;

  return (
    <>
      <PageHeader
        back={{ href: "/revaluation", label: "Revaluation" }}
        title="New revaluation"
        subtitle={`Open foreign balances on ${formatDate(date)}, at the rate table's rates for that day.`}
      />
      <FilterForm action="/revaluation/new" submitLabel="Preview">
        <div>
          <label className={label} htmlFor="date">Revaluation date</label>
          <input id="date" name="date" type="date" defaultValue={date} className={input} />
        </div>
      </FilterForm>

      {preview.blockedBy && (
        <Notice tone="warning" className="mb-5">
          The last revaluation is {preview.blockedBy.label} on {formatDate(preview.blockedBy.revaluationDate)}. A new
          one must be dated after it.
        </Notice>
      )}
      {preview.missingRates.length > 0 && (
        <Notice tone="warning" className="mb-5">
          There is no {preview.missingRates.join(", ")} rate on or before {formatDate(date)}.{" "}
          <Link href="/settings/currencies" className="underline">
            Add it in Currencies
          </Link>
          , then preview again.
        </Notice>
      )}

      <BoxTitle>Open foreign balances</BoxTitle>
      <Card>
        {preview.rows.length === 0 ? (
          <EmptyState title="No foreign balances on this date">
            There are no open foreign invoices, bills or cash balances to revalue.
          </EmptyState>
        ) : (
          <RevaluationRows rows={preview.rows} baseCurrency={company.baseCurrency} netGain={preview.netGain} />
        )}
      </Card>

      {preview.rows.length > 0 && (
        <section className="mt-6">
          <BoxTitle>Post the revaluation</BoxTitle>
          <Card className="p-4">
            <ul className="mb-4 list-disc space-y-1 pl-5 text-sm text-slate-600">
              <li>
                Receivables and payables are adjusted on {formatDate(date)} and put back on{" "}
                {formatDate(addDays(date, 1))}, so invoices and bills keep the rates they were booked at.
              </li>
              <li>Foreign cash accounts keep their new value.</li>
              <li>Both dates must be in an open period. Only the latest revaluation can be voided.</li>
            </ul>
            {preview.nothingToPost && preview.missingRates.length === 0 && (
              <p className="mb-3 text-sm text-slate-500">
                Every balance is already at this date&apos;s rate: there is nothing to post.
              </p>
            )}
            <PostRevaluationForm date={date} disabled={blocked} />
          </Card>
        </section>
      )}
    </>
  );
}
