import Link from "next/link";
import { can } from "@/lib/auth/permissions";
import { ledgerContext } from "@/lib/context";
import { listAssetClasses, listAssets, registerCheck } from "@/lib/assets";
import { formatDate, todayIso } from "@/lib/dates";
import { money, sum, toDbAmount } from "@/lib/money";
import { formatTaxRate } from "@/lib/tax/format";
import { Amount, Badge, btn, Card, EmptyState, ExportLink, PageHeader, td, tdRight, th, thRight } from "@/components/ui";
import { LedgerCheck } from "./ledger-check";

export const metadata = { title: "Fixed assets" };

export default async function AssetsPage() {
  const { db, companyId, company, role, canWrite } = await ledgerContext();
  const today = todayIso();
  const [assets, classes, check] = await Promise.all([
    listAssets(db, companyId),
    listAssetClasses(db, companyId),
    registerCheck(db, companyId, today),
  ]);
  const held = assets.filter((a) => !a.disposedDate);
  const total = (key: "cost" | "accumulated" | "netBookValue") => toDbAmount(sum(held.map((a) => a[key])));
  const canSetUp = can(role, "accounting.settings");

  return (
    <>
      <PageHeader
        title="Fixed assets"
        subtitle={`${company.name} · the register of equipment, vehicles and other long-lived assets, and their depreciation · ${company.baseCurrency}`}
        actions={
          <>
            {assets.length > 0 && <ExportLink href="/export/assets" />}
            <Link href="/assets/classes" className={btn.secondary}>
              Asset classes
            </Link>
            <Link href="/assets/depreciation" className={btn.secondary}>
              Depreciation
            </Link>
            {canWrite && classes.some((c) => c.isActive) && (
              <Link href="/assets/new" className={btn.primary}>
                New asset
              </Link>
            )}
          </>
        }
      />
      {assets.length > 0 && <LedgerCheck check={check.check} reconciles={check.reconciles} asOf={today} />}
      <Card>
        {assets.length === 0 ? (
          <EmptyState title="No assets yet">
            {classes.length === 0 ? (
              canSetUp ? (
                <>
                  Start with the{" "}
                  <Link href="/assets/classes" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
                    asset classes
                  </Link>
                  : each has a yearly rate and the accounts it posts to.
                </>
              ) : (
                <>An owner or accountant sets up the asset classes first.</>
              )
            ) : (
              <>Add the assets you own. Buying one is recorded as a bill or a journal entry; the register only depreciates it.</>
            )}
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Asset</th>
                <th className={th}>Class</th>
                <th className={th}>Bought</th>
                <th className={thRight}>Cost</th>
                <th className={thRight}>Accumulated depreciation</th>
                <th className={thRight}>Net book value</th>
                <th className={th}>Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {assets.map((a) => (
                <tr key={a.id} className="hover:bg-neutral-50">
                  <td className={`${td} font-medium`}>
                    <Link href={`/assets/${a.id}`} className="text-navy-800 hover:underline">
                      {a.name}
                    </Link>
                    {a.reference && <span className="ml-2 text-xs font-normal text-neutral-500">{a.reference}</span>}
                  </td>
                  <td className={td}>
                    {a.className} <span className="text-xs text-neutral-500">{formatTaxRate(a.rate)}</span>
                  </td>
                  <td className={td}>{formatDate(a.acquiredDate)}</td>
                  <td className={tdRight}>
                    <Amount value={a.cost} />
                  </td>
                  <td className={tdRight}>
                    <Amount value={a.accumulated} blankZero />
                  </td>
                  <td className={tdRight}>
                    <Amount value={a.netBookValue} />
                  </td>
                  <td className={td}>
                    {a.disposedDate ? (
                      <Badge>Disposed {formatDate(a.disposedDate)}</Badge>
                    ) : money(a.netBookValue).isZero() ? (
                      <Badge tone="blue">Fully depreciated</Badge>
                    ) : (
                      <Badge tone="green">In use</Badge>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-neutral-300 bg-neutral-50 font-semibold text-neutral-900">
                <td className={td} colSpan={3}>
                  Assets held
                </td>
                <td className={tdRight}>
                  <Amount value={total("cost")} />
                </td>
                <td className={tdRight}>
                  <Amount value={total("accumulated")} />
                </td>
                <td className={tdRight}>
                  <Amount value={total("netBookValue")} />
                </td>
                <td className={td}></td>
              </tr>
            </tfoot>
          </table>
        )}
      </Card>
      {assets.length > 0 && (
        <p className="mt-4 text-sm text-neutral-500">
          The{" "}
          <Link href="/reports/fixed-assets" className="underline">
            fixed asset schedule
          </Link>{" "}
          shows a year by class: opening value, additions, depreciation and closing value.
        </p>
      )}
    </>
  );
}
