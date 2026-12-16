import Link from "next/link";
import { can } from "@/lib/auth/permissions";
import { ledgerContext } from "@/lib/context";
import { listAssetClasses, listAssets, registerCheck } from "@/lib/assets";
import { formatDate, todayIso } from "@/lib/dates";
import { money, sum, toDbAmount } from "@/lib/money";
import { formatTaxRate } from "@/lib/tax/format";
import { RowMenu } from "@/components/list-controls";
import { ListCard, ListFooter, listHead, ListTable, ListToolbar, listUrl, menuCell, menuHead, slicePage } from "@/components/list-page";
import { Stat, StatStrip } from "@/components/stats";
import { Amount, Badge, btn, EmptyState, ExportLink, PageHeader, rowClickable, rowLink, td, tdRight, th, thRight } from "@/components/ui";
import { LedgerCheck } from "./ledger-check";
import { AssetTabs } from "./subnav";

export const metadata = { title: "Fixed assets" };

const FILTERS = [
  { key: "all", label: "All" },
  { key: "held", label: "In use" },
  { key: "disposed", label: "Disposed" },
] as const;

/** The asset register, laid out like the other lists: held totals on top, then the list with its filters. */
export default async function AssetsPage({ searchParams }: PageProps<"/assets">) {
  const sp = await searchParams;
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

  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const filter = FILTERS.find((f) => f.key === sp.status)?.key ?? "all";
  const needle = q.toLowerCase();
  const matching = assets.filter(
    (a) =>
      (filter === "all" || (filter === "held") === !a.disposedDate) &&
      (!needle || [a.name, a.reference, a.className].some((v) => v?.toLowerCase().includes(needle))),
  );
  const { rows, total: count, page, pages } = slicePage(matching, Math.max(1, Math.floor(Number(sp.page)) || 1));
  const filtered = Boolean(q) || filter !== "all";
  const url = (o: { status?: string; page?: number }) => listUrl("/assets", { status: o.status ?? filter, q, page: o.page });

  return (
    <>
      <PageHeader
        title="Fixed assets"
        subtitle={`${company.name} · the register of equipment, vehicles and other long-lived assets, and their depreciation · ${company.baseCurrency}`}
        actions={
          <>
            {assets.length > 0 && <ExportLink href="/export/assets" />}
            {canWrite && classes.some((c) => c.isActive) && (
              <Link href="/assets/new" className={btn.primary}>
                New asset
              </Link>
            )}
          </>
        }
      />
      <AssetTabs current="/assets" />
      {assets.length > 0 && <LedgerCheck check={check.check} reconciles={check.reconciles} asOf={today} />}

      {assets.length > 0 && (
        <StatStrip className="mb-5">
          <Stat
            title="Cost"
            subtitle={`${held.length} asset${held.length === 1 ? "" : "s"} held`}
            value={<Amount value={total("cost")} />}
          />
          <Stat title="Accumulated depreciation" subtitle="Charged by posted runs" value={<Amount value={total("accumulated")} />} />
          <Stat
            title="Net book value"
            subtitle={`On ${formatDate(today)}`}
            value={<Amount value={total("netBookValue")} />}
            note={
              <Link href="/reports/fixed-assets" className="hover:underline">
                Fixed asset schedule →
              </Link>
            }
          />
        </StatStrip>
      )}

      <ListCard
        toolbar={
          <ListToolbar
            action="/assets"
            chips={FILTERS.map((f) => ({ label: f.label, href: url({ status: f.key }), active: filter === f.key }))}
            chipsLabel="Asset status"
            keep={{ status: filter }}
            search={{ placeholder: "Search name, tag or class", label: "Search assets", value: q }}
          />
        }
      >
        {rows.length === 0 ? (
          filtered ? (
            <EmptyState title="No assets match" />
          ) : (
            <EmptyState title="No assets yet">
              {classes.length === 0 ? (
                canSetUp ? (
                  <>
                    Start with the{" "}
                    <Link href="/assets/classes" className="font-medium text-slate-900 underline">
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
          )
        ) : (
          <>
            <ListTable>
              <thead className={listHead}>
                <tr>
                  <th className={`${th} w-full`}>Asset</th>
                  <th className={th}>Class</th>
                  <th className={th}>Bought</th>
                  <th className={th}>Status</th>
                  <th className={thRight}>Cost</th>
                  <th className={thRight}>Accumulated</th>
                  <th className={thRight}>Net book value</th>
                  <th className={menuHead}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((a) => (
                  <tr key={a.id} className={rowClickable}>
                    <td className={td}>
                      <Link href={`/assets/${a.id}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                        {a.name}
                      </Link>
                      {a.reference && <span className="ml-2 text-xs text-slate-500">{a.reference}</span>}
                    </td>
                    <td className={`${td} whitespace-nowrap`}>
                      {a.className} <span className="text-xs text-slate-500">{formatTaxRate(a.rate)}</span>
                    </td>
                    <td className={`${td} whitespace-nowrap text-slate-500`}>{formatDate(a.acquiredDate)}</td>
                    <td className={`${td} whitespace-nowrap`}>
                      {a.disposedDate ? (
                        <Badge>Disposed {formatDate(a.disposedDate)}</Badge>
                      ) : money(a.netBookValue).isZero() ? (
                        <Badge tone="neutral">Fully depreciated</Badge>
                      ) : (
                        <Badge tone="ok">In use</Badge>
                      )}
                    </td>
                    <td className={tdRight}>
                      <Amount value={a.cost} />
                    </td>
                    <td className={tdRight}>
                      <Amount value={a.accumulated} blankZero />
                    </td>
                    <td className={tdRight}>
                      <Amount value={a.netBookValue} />
                    </td>
                    <td className={menuCell}>
                      <RowMenu
                        label={a.name}
                        items={[
                          { href: `/assets/${a.id}`, label: "View" },
                          ...(canWrite ? [{ href: `/assets/${a.id}/edit`, label: "Edit" }] : []),
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
            <ListFooter total={count} page={page} pages={pages} shown={rows.length} href={(p) => url({ page: p })} />
          </>
        )}
      </ListCard>
    </>
  );
}
