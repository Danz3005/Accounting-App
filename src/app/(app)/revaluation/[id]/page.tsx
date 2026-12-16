import Link from "next/link";
import { notFound } from "next/navigation";
import { multiCurrencyContext } from "@/lib/context";
import { getRevaluation } from "@/lib/currency";
import { formatDate } from "@/lib/dates";
import { LedgerError } from "@/lib/ledger";
import { Badge, Card, PageHeader } from "@/components/ui";
import { VoidRevaluationButton } from "../revaluation-forms";
import { RevaluationRows } from "../rows-table";

export const metadata = { title: "Revaluation" };

const entryLabel = (n: number | null) => (n === null ? "Draft entry" : `Entry #${n}`);

export default async function RevaluationPage({ params }: PageProps<"/revaluation/[id]">) {
  const { db, companyId, company, canWrite } = await multiCurrencyContext();
  const id = Number((await params).id);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  const rev = await getRevaluation(db, companyId, id).catch((err) => {
    if (err instanceof LedgerError && err.code === "NOT_FOUND") notFound();
    throw err;
  });
  const entries = [
    { entry: rev.openItemsEntry, what: "Receivables and payables at the new rate" },
    { entry: rev.unwindEntry, what: "Receivables and payables back to their booked rates" },
    { entry: rev.bankEntry, what: "Foreign bank accounts at the new rate" },
  ].filter((e) => e.entry !== null);

  return (
    <>
      <PageHeader
        back={{ href: "/revaluation", label: "Revaluation" }}
        title={
          <span className="flex items-center gap-3">
            {rev.label} {rev.status === "posted" ? <Badge tone="green">Posted</Badge> : <Badge>Void</Badge>}
          </span>
        }
        subtitle={`Foreign balances on ${formatDate(rev.revaluationDate)}${rev.createdByName ? ` · posted by ${rev.createdByName}` : ""}`}
        actions={rev.canVoid && canWrite && <VoidRevaluationButton revaluationId={rev.id} label={rev.label} />}
      />
      {rev.status === "void" && (
        <div className="mb-4 rounded-md border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm text-neutral-700">
          This revaluation was voided{rev.voidedByName ? ` by ${rev.voidedByName}` : ""}: each of its entries was reversed on
          its own date.
        </div>
      )}
      {rev.status === "posted" && !rev.canVoid && (
        <p className="mb-4 text-sm text-neutral-500">A later revaluation exists, so this one can no longer be voided.</p>
      )}
      {rev.notes && <p className="mb-4 text-sm text-neutral-600">{rev.notes}</p>}

      <Card>
        <RevaluationRows rows={rev.lines} baseCurrency={company.baseCurrency} netGain={rev.netGain} />
      </Card>

      <Card className="mt-6">
        <div className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">Journal entries</div>
        <ul className="divide-y divide-neutral-100">
          {entries.map(({ entry, what }) => (
            <li key={entry!.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
              <span>
                <Link href={`/journal/${entry!.id}`} className="font-medium text-navy-800 hover:underline">
                  {entryLabel(entry!.entryNumber)}
                </Link>
                <span className="ml-3 text-neutral-600">{what}</span>
              </span>
              <span className="text-neutral-500">{formatDate(entry!.entryDate)}</span>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
