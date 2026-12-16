import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { ACCOUNT_TYPE_LABELS, accountBalances, listAccounts, normalBalance } from "@/lib/ledger";
import { ACCOUNT_TYPES, type Account } from "@/db/schema";
import { importedMessage } from "@/lib/imports/fields";
import { money, sum } from "@/lib/money";
import { Amount, Badge, btn, Card, ExportLink, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Chart of accounts" };

export default async function AccountsPage({ searchParams }: PageProps<"/accounts">) {
  const { db, companyId, canWrite } = await ledgerContext();
  const imported = importedMessage("accounts", await searchParams);
  const [all, balances] = await Promise.all([listAccounts(db, companyId), accountBalances(db, companyId)]);
  const balanceOf = new Map(balances.map((b) => [b.accountId, b.balance]));

  const children = new Map<number | null, Account[]>();
  for (const a of all) {
    const key = a.parentId ?? null;
    children.set(key, [...(children.get(key) ?? []), a]);
  }
  /** A header's balance is the sum of everything beneath it. */
  const rollup = (a: Account): string =>
    a.isPostable
      ? (balanceOf.get(a.id) ?? "0")
      : sum((children.get(a.id) ?? []).map(rollup)).toFixed(4);

  /** Accounts of one type in tree order, with their depth for indentation. */
  const rowsFor = (type: string) => {
    const rows: Array<{ account: Account; depth: number }> = [];
    const walk = (parent: number | null, depth: number) => {
      for (const a of (children.get(parent) ?? []).filter((x) => x.type === type)) {
        rows.push({ account: a, depth });
        walk(a.id, depth + 1);
      }
    };
    walk(null, 0);
    return rows;
  };

  return (
    <>
      <PageHeader
        title="Chart of accounts"
        subtitle="Balances are shown in each account's normal direction and include posted entries only."
        actions={
          <>
            <ExportLink href="/export/accounts" />
            {canWrite && (
              <>
                <Link href="/accounts/import" className={btn.secondary}>
                  Import CSV
                </Link>
                <Link href="/accounts/new" className={btn.primary}>
                  New account
                </Link>
              </>
            )}
          </>
        }
      />
      {imported && (
        <p role="status" className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {imported}
        </p>
      )}
      <div className="space-y-6">
        {ACCOUNT_TYPES.map((type) => {
          const rows = rowsFor(type);
          if (rows.length === 0) return null;
          const total = sum(rows.filter((r) => r.depth === 0).map((r) => money(rollup(r.account))));
          return (
            <Card key={type}>
              <div className="flex items-center justify-between border-b border-neutral-200 px-4 py-3">
                <h2 className="text-sm font-semibold">
                  {ACCOUNT_TYPE_LABELS[type]}
                  <span className="ml-2 text-xs font-normal text-neutral-500">
                    normal balance: {normalBalance(type)}
                  </span>
                </h2>
                <span className="text-sm font-semibold">
                  <Amount value={total.toFixed(4)} />
                </span>
              </div>
              <table className="w-full">
                <thead className="border-b border-neutral-200">
                  <tr>
                    <th className={`${th} w-28`}>Code</th>
                    <th className={th}>Name</th>
                    <th className={th}></th>
                    <th className={thRight}>Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {rows.map(({ account: a, depth }) => (
                    <tr key={a.id} className={`hover:bg-neutral-50 ${a.isActive ? "" : "opacity-50"}`}>
                      <td className={`${td} tabular-nums text-neutral-500`}>{a.code}</td>
                      <td className={td} style={{ paddingLeft: `${1 + depth * 1.25}rem` }}>
                        <Link
                          href={`/accounts/${a.id}`}
                          className={`hover:underline ${a.isPostable ? "text-neutral-900" : "font-semibold text-neutral-900"}`}
                        >
                          {a.name}
                        </Link>
                      </td>
                      <td className={td}>
                        <span className="flex gap-1">
                          {!a.isPostable && <Badge>Header</Badge>}
                          {!a.isActive && <Badge tone="red">Inactive</Badge>}
                        </span>
                      </td>
                      <td className={`${tdRight} ${a.isPostable ? "" : "font-semibold"}`}>
                        <Amount value={rollup(a)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          );
        })}
      </div>
    </>
  );
}
