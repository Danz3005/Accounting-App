import Link from "next/link";
import { multiCurrencyWriteContext } from "@/lib/context";
import { previewRevaluation } from "@/lib/currency";
import { addDays, formatDate, isIsoDate, lastDayOfMonth, todayIso } from "@/lib/dates";
import { btn, Card, EmptyState, input, label, PageHeader } from "@/components/ui";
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
      <form className="mb-4 flex flex-wrap items-end gap-3" method="get">
        <div>
          <label className={label} htmlFor="date">Revaluation date</label>
          <input id="date" name="date" type="date" defaultValue={date} className={input} />
        </div>
        <button type="submit" className={btn.secondary}>
          Preview
        </button>
      </form>

      {preview.blockedBy && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          The last revaluation is {preview.blockedBy.label} on {formatDate(preview.blockedBy.revaluationDate)}. A new one must
          be dated after it.
        </div>
      )}
      {preview.missingRates.length > 0 && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          There is no {preview.missingRates.join(", ")} rate on or before {formatDate(date)}.{" "}
          <Link href="/settings/currencies" className="underline">
            Add it under Settings → Currencies
          </Link>
          , then preview again.
        </div>
      )}

      <Card>
        {preview.rows.length === 0 ? (
          <EmptyState title="No foreign balances on this date">
            There are no open foreign invoices, bills or bank balances to revalue.
          </EmptyState>
        ) : (
          <RevaluationRows rows={preview.rows} baseCurrency={company.baseCurrency} netGain={preview.netGain} />
        )}
      </Card>

      {preview.rows.length > 0 && (
        <Card className="mt-6 p-5">
          <h2 className="text-base font-semibold">Post</h2>
          <ul className="mb-4 mt-2 list-disc space-y-1 pl-5 text-sm text-neutral-600">
            <li>
              Receivables and payables are adjusted on {formatDate(date)} and put back on {formatDate(addDays(date, 1))}, so
              invoices and bills keep the rates they were booked at.
            </li>
            <li>Foreign bank accounts keep their new value.</li>
            <li>Both dates must be in an open period. Only the latest revaluation can be voided.</li>
          </ul>
          {preview.nothingToPost && preview.missingRates.length === 0 && (
            <p className="mb-3 text-sm text-neutral-500">Every balance is already at this date&apos;s rate: there is nothing to post.</p>
          )}
          <PostRevaluationForm date={date} disabled={blocked} />
        </Card>
      )}
    </>
  );
}
