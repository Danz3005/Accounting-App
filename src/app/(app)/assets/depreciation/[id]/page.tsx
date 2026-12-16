import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { getDepreciationRun } from "@/lib/assets";
import { formatDate } from "@/lib/dates";
import { orNotFound, parseId } from "@/lib/load";
import { Amount, Badge, Card, PageHeader, td, tdRight, th, thRight } from "@/components/ui";
import { VoidDepreciationRunButton } from "../../asset-forms";

export const metadata = { title: "Depreciation run" };

const entryLabel = (n: number | null) => (n === null ? "Draft entry" : `Entry #${n}`);

export default async function DepreciationRunPage({ params }: PageProps<"/assets/depreciation/[id]">) {
  const { db, companyId, canWrite } = await ledgerContext();
  const id = parseId((await params).id);
  const run = await orNotFound(getDepreciationRun(db, companyId, id));
  const entries = [
    { entry: run.entry, what: "Depreciation expense and accumulated depreciation" },
    ...(run.voidEntry ? [{ entry: run.voidEntry, what: "Reversal, from voiding the run" }] : []),
  ];

  return (
    <>
      <PageHeader
        back={{ href: "/assets/depreciation", label: "Depreciation" }}
        title={
          <span className="flex items-center gap-3">
            {run.label} {run.status === "posted" ? <Badge tone="green">Posted</Badge> : <Badge>Void</Badge>}
          </span>
        }
        subtitle={`Depreciation up to ${formatDate(run.runDate)}${run.createdByName ? ` · posted by ${run.createdByName}` : ""}`}
        actions={run.canVoid && canWrite && <VoidDepreciationRunButton runId={run.id} label={run.label} />}
      />
      {run.status === "void" && (
        <div className="mb-4 rounded-md border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm text-neutral-700">
          This run was voided{run.voidedByName ? ` by ${run.voidedByName}` : ""}: its entry was reversed on the same date, and
          the next run charges these months again.
        </div>
      )}
      {run.status === "posted" && !run.canVoid && (
        <p className="mb-4 text-sm text-neutral-500">A later run exists, so this one can no longer be voided.</p>
      )}
      {run.notes && <p className="mb-4 text-sm text-neutral-600">{run.notes}</p>}

      <Card>
        <table className="w-full">
          <thead className="border-b border-neutral-200">
            <tr>
              <th className={th}>Asset</th>
              <th className={th}>Class</th>
              <th className={thRight}>Cost</th>
              <th className={thRight}>Charged</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {run.lines.map((l) => (
              <tr key={l.assetId} className="hover:bg-neutral-50">
                <td className={`${td} font-medium`}>
                  <Link href={`/assets/${l.assetId}`} className="text-navy-800 hover:underline">
                    {l.name}
                  </Link>
                  {l.reference && <span className="ml-2 text-xs font-normal text-neutral-500">{l.reference}</span>}
                </td>
                <td className={td}>{l.className}</td>
                <td className={tdRight}>
                  <Amount value={l.cost} />
                </td>
                <td className={tdRight}>
                  <Amount value={l.amount} />
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-neutral-300 bg-neutral-50 font-semibold text-neutral-900">
              <td className={td} colSpan={3}>
                Total
              </td>
              <td className={tdRight}>
                <Amount value={run.total} />
              </td>
            </tr>
          </tfoot>
        </table>
      </Card>

      <Card className="mt-6">
        <div className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">Journal entries</div>
        <ul className="divide-y divide-neutral-100">
          {entries.map(({ entry, what }) => (
            <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
              <span>
                <Link href={`/journal/${entry.id}`} className="font-medium text-navy-800 hover:underline">
                  {entryLabel(entry.entryNumber)}
                </Link>
                <span className="ml-3 text-neutral-600">{what}</span>
              </span>
              <span className="text-neutral-500">{formatDate(run.runDate)}</span>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
