import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { formatDepreciationNumber, getAsset } from "@/lib/assets";
import { formatDate, todayIso } from "@/lib/dates";
import { orNotFound, parseId } from "@/lib/load";
import { money } from "@/lib/money";
import { formatTaxRate } from "@/lib/tax/format";
import { Amount, Badge, btn, Card, EmptyState, PageHeader, td, tdRight, th, thRight } from "@/components/ui";
import { DeleteAssetButton, DisposeAssetForm, RestoreAssetButton } from "../asset-forms";

export const metadata = { title: "Asset" };

export default async function AssetPage({ params }: PageProps<"/assets/[id]">) {
  const { db, companyId, canWrite } = await ledgerContext();
  const id = parseId((await params).id);
  const asset = await orNotFound(getAsset(db, companyId, id));
  const facts: Array<[string, React.ReactNode]> = [
    ["Class", `${asset.className} · ${formatTaxRate(asset.rate)} a year`],
    ["Bought", formatDate(asset.acquiredDate)],
    ...(asset.depreciationStartDate !== asset.acquiredDate
      ? ([["Depreciated here from", formatDate(asset.depreciationStartDate)]] as Array<[string, React.ReactNode]>)
      : []),
    ["Cost", <Amount key="cost" value={asset.cost} />],
    ...(!money(asset.openingAccumulated).isZero()
      ? ([["Depreciation brought over", <Amount key="opening" value={asset.openingAccumulated} />]] as Array<[string, React.ReactNode]>)
      : []),
    ["Depreciation charged here", <Amount key="charged" value={asset.charged} />],
    ["Net book value", <Amount key="nbv" value={asset.netBookValue} />],
  ];

  return (
    <>
      <PageHeader
        back={{ href: "/assets", label: "Fixed assets" }}
        title={
          <span className="flex items-center gap-3">
            {asset.name}
            {asset.disposedDate ? (
              <Badge>Disposed</Badge>
            ) : money(asset.netBookValue).isZero() ? (
              <Badge tone="blue">Fully depreciated</Badge>
            ) : (
              <Badge tone="green">In use</Badge>
            )}
          </span>
        }
        subtitle={asset.reference ?? undefined}
        actions={
          canWrite && (
            <>
              {asset.canDelete && <DeleteAssetButton assetId={asset.id} name={asset.name} />}
              <Link href={`/assets/${asset.id}/edit`} className={btn.secondary}>
                Edit
              </Link>
            </>
          )
        }
      />
      {asset.disposedDate && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm text-neutral-700">
          <span>
            Disposed of on {formatDate(asset.disposedDate)}. It is out of the register from that date and is no longer
            depreciated.
          </span>
          {canWrite && <RestoreAssetButton assetId={asset.id} />}
        </div>
      )}
      <Card className="p-5">
        <dl className="grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
          {facts.map(([name, value]) => (
            <div key={name}>
              <dt className="text-xs font-medium text-neutral-500">{name}</dt>
              <dd className="mt-0.5 text-sm text-neutral-900">{value}</dd>
            </div>
          ))}
        </dl>
        {asset.notes && <p className="mt-4 border-t border-neutral-200 pt-4 text-sm text-neutral-600">{asset.notes}</p>}
      </Card>

      <Card className="mt-6">
        <h2 className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">Depreciation</h2>
        {asset.history.length === 0 ? (
          <EmptyState title="Not depreciated yet">
            The next{" "}
            <Link href="/assets/depreciation" className="underline">
              depreciation run
            </Link>{" "}
            charges it from {formatDate(asset.depreciationStartDate)}.
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Run</th>
                <th className={th}>To</th>
                <th className={th}>Status</th>
                <th className={thRight}>Charged</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {asset.history.map((h) => (
                <tr key={h.runId} className={h.status === "void" ? "text-neutral-400" : ""}>
                  <td className={`${td} font-medium`}>
                    <Link href={`/assets/depreciation/${h.runId}`} className="text-navy-800 hover:underline">
                      {formatDepreciationNumber(h.runNumber)}
                    </Link>
                  </td>
                  <td className={td}>{formatDate(h.runDate)}</td>
                  <td className={td}>{h.status === "posted" ? <Badge tone="green">Posted</Badge> : <Badge>Void</Badge>}</td>
                  <td className={tdRight}>
                    <Amount value={h.amount} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {canWrite && !asset.disposedDate && (
        <Card className="mt-6 p-4">
          <h2 className="text-sm font-semibold">Sold or scrapped</h2>
          <p className="mt-1 max-w-2xl text-sm text-neutral-500">
            Takes the asset out of the register and stops its depreciation from that month. Nothing is posted: record the
            sale itself as a journal entry (accumulated depreciation and the money received in, the cost out, the difference
            as a gain or loss).
          </p>
          <DisposeAssetForm assetId={asset.id} defaultDate={todayIso()} />
        </Card>
      )}
    </>
  );
}
