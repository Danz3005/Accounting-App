import Link from "next/link";
import { can } from "@/lib/auth/permissions";
import { ledgerContext } from "@/lib/context";
import { assetClassAccounts, listAssetClasses } from "@/lib/assets";
import { listAccounts } from "@/lib/ledger";
import { formatTaxRate } from "@/lib/tax/format";
import { Badge, BoxTitle, btn, Card, EmptyState, PageHeader, TableScroll, td, tdRight, th, thRight } from "@/components/ui";
import { AssetClassForm } from "../asset-forms";
import { AssetTabs } from "../subnav";

export const metadata = { title: "Asset classes" };

export default async function AssetClassesPage({ searchParams }: PageProps<"/assets/classes">) {
  const { db, companyId, role } = await ledgerContext();
  const sp = await searchParams;
  const [classes, options, accounts] = await Promise.all([
    listAssetClasses(db, companyId),
    assetClassAccounts(db, companyId),
    listAccounts(db, companyId),
  ]);
  // Which accounts depreciation posts to: owners and accountants.
  const canSetUp = can(role, "accounting.settings");
  const editId = canSetUp ? Number(sp.edit) || 0 : 0;
  const accountLabel = (id: number) => {
    const a = accounts.find((x) => x.id === id);
    return a ? `${a.code} · ${a.name}` : "";
  };
  const pick = ({ id, code, name }: { id: number; code: string; name: string }) => ({ id, code, name });
  const assetAccounts = options.assets.map(pick);
  const expenseAccounts = options.expenses.map(pick);

  return (
    <>
      <PageHeader
        title="Asset classes"
        subtitle="Each kind of asset has a yearly depreciation rate and three accounts: its cost, its accumulated depreciation and the depreciation expense."
      />
      <AssetTabs current="/assets/classes" />
      {canSetUp && (
        <section className="mb-6">
          <BoxTitle>New asset class</BoxTitle>
          <Card className="p-4">
            <AssetClassForm assetAccounts={assetAccounts} expenseAccounts={expenseAccounts} />
          </Card>
        </section>
      )}
      <BoxTitle count={classes.length}>All asset classes</BoxTitle>
      <Card>
        {classes.length === 0 ? (
          <EmptyState title="No asset classes yet">
            Add one for each kind of asset you own, such as office equipment, computers, vehicles or buildings.
          </EmptyState>
        ) : (
          <TableScroll>
            <table className="w-full">
              <thead className="border-b border-slate-200">
                <tr>
                  <th className={th}>Class</th>
                  <th className={thRight}>Rate a year</th>
                  <th className={th}>Cost</th>
                  <th className={th}>Accumulated depreciation</th>
                  <th className={th}>Expense</th>
                  <th className={thRight}>Assets</th>
                  <th className={th}>Status</th>
                  <th className={th}></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {classes.map((c) =>
                  c.id === editId ? (
                    <tr key={c.id} className="bg-slate-50">
                      <td className={td} colSpan={8}>
                        <AssetClassForm
                          assetAccounts={assetAccounts}
                          expenseAccounts={expenseAccounts}
                          editing={{
                            id: c.id,
                            name: c.name,
                            rate: formatTaxRate(c.rate).slice(0, -1),
                            assetAccountId: c.assetAccountId,
                            accumulatedAccountId: c.accumulatedAccountId,
                            expenseAccountId: c.expenseAccountId,
                            isActive: c.isActive,
                            depreciated: c.depreciated,
                          }}
                        />
                      </td>
                    </tr>
                  ) : (
                    <tr key={c.id}>
                      <td className={`${td} font-medium text-slate-900`}>{c.name}</td>
                      <td className={`${tdRight} tabular-nums`}>{formatTaxRate(c.rate)}</td>
                      <td className={td}>{accountLabel(c.assetAccountId)}</td>
                      <td className={td}>{accountLabel(c.accumulatedAccountId)}</td>
                      <td className={td}>{accountLabel(c.expenseAccountId)}</td>
                      <td className={`${tdRight} tabular-nums`}>{c.assets}</td>
                      <td className={td}>{c.isActive ? <Badge tone="ok">Active</Badge> : <Badge>Inactive</Badge>}</td>
                      <td className={`${td} text-right`}>
                        {canSetUp && (
                          <Link href={`/assets/classes?edit=${c.id}`} className={btn.ghost} scroll={false}>
                            Edit
                          </Link>
                        )}
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </TableScroll>
        )}
      </Card>
      {!canSetUp && <p className="mt-3 text-sm text-slate-500">Only owners and accountants can add or change asset classes.</p>}
      <p className="mt-3 max-w-3xl text-sm text-slate-500">
        Accumulated depreciation is an asset account with a credit balance. If the chart has none yet, add one in{" "}
        <Link href="/accounts" className="underline">
          Chart of accounts
        </Link>{" "}
        first.
      </p>
    </>
  );
}
