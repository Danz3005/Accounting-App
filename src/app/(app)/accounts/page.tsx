import Link from "next/link";
import Form from "next/form";
import { ledgerContext } from "@/lib/context";
import { ACCOUNT_TYPE_LABELS, accountBalances, listAccounts } from "@/lib/ledger";
import { ACCOUNT_TYPES, type Account, type AccountType } from "@/db/schema";
import { importedMessage } from "@/lib/imports/fields";
import { money, sum } from "@/lib/money";
import { FilterSelect, RowMenu } from "@/components/list-controls";
import { ListCard, listHead, ListTable, ListTabs, listUrl, menuCell, menuHead } from "@/components/list-page";
import {
  Amount,
  Badge,
  btn,
  EmptyState,
  ExportLink,
  Notice,
  PageHeader,
  rowClickable,
  rowGroup,
  rowLink,
  SearchBox,
  td,
  tdRight,
  th,
  thRight,
} from "@/components/ui";

export const metadata = { title: "Chart of accounts" };

/** The tabs across the card: every type, or one. */
const TABS: ReadonlyArray<{ key: "all" | AccountType; label: string }> = [
  { key: "all", label: "All" },
  { key: "asset", label: "Assets" },
  { key: "liability", label: "Liabilities" },
  { key: "equity", label: "Equity" },
  { key: "income", label: "Income" },
  { key: "expense", label: "Expenses" },
];

const GROUP_LABELS: Record<AccountType, string> = {
  asset: "Assets",
  liability: "Liabilities",
  equity: "Equity",
  income: "Income",
  expense: "Expenses",
};

const SHOW = [
  { key: "active", label: "Active" },
  { key: "inactive", label: "Inactive" },
  { key: "all", label: "All" },
] as const;

/**
 * The chart of accounts as one card: type tabs, the Show filter and search, then one table with a
 * row per type (its total) and the accounts beneath it in tree order. Filters live in the URL
 * (type, show, q). A type's total is always the whole type's balance, whatever the filter shows.
 */
export default async function AccountsPage({ searchParams }: PageProps<"/accounts">) {
  const sp = await searchParams;
  const { db, companyId, canWrite } = await ledgerContext();
  const imported = importedMessage("accounts", sp);
  const tab = TABS.find((t) => t.key === sp.type)?.key ?? "all";
  const show = SHOW.find((s) => s.key === sp.show)?.key ?? "active";
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const needle = q.toLowerCase();

  const [all, balances] = await Promise.all([listAccounts(db, companyId), accountBalances(db, companyId)]);
  const balanceOf = new Map(balances.map((b) => [b.accountId, b.balance]));

  const children = new Map<number | null, Account[]>();
  for (const a of all) {
    const key = a.parentId ?? null;
    children.set(key, [...(children.get(key) ?? []), a]);
  }
  /** A header's balance is the sum of everything beneath it. */
  const rollup = (a: Account): string =>
    a.isPostable ? (balanceOf.get(a.id) ?? "0") : sum((children.get(a.id) ?? []).map(rollup)).toFixed(4);

  const shown = (a: Account) =>
    (show === "all" || a.isActive === (show === "active")) &&
    (needle === "" || a.code.toLowerCase().includes(needle) || a.name.toLowerCase().includes(needle));

  /** Accounts of one type in tree order, with their depth for indentation. */
  const treeFor = (type: AccountType) => {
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

  const groups = ACCOUNT_TYPES.filter((type) => tab === "all" || type === tab).map((type) => {
    const tree = treeFor(type);
    return {
      type,
      total: sum(tree.filter((r) => r.depth === 0).map((r) => money(rollup(r.account)))).toFixed(4),
      rows: tree.filter((r) => shown(r.account)),
    };
  });
  const visible = groups.filter((g) => g.rows.length > 0);
  const tabHref = (key: string) => listUrl("/accounts", { type: key, show: show === "active" ? null : show, q });

  return (
    <>
      <PageHeader
        title="Accounts"
        subtitle="Chart of accounts"
        actions={
          <>
            <ExportLink href="/export/accounts" />
            {canWrite && (
              <>
                <Link href="/accounts/import" className={btn.secondary}>
                  Import
                </Link>
                <Link href="/accounts/new" className={btn.primary}>
                  + New account
                </Link>
              </>
            )}
          </>
        }
      />
      {imported && <Notice className="mb-5">{imported}</Notice>}
      <ListCard
        toolbar={
          <>
            <ListTabs label="Account type" tabs={TABS.map((t) => ({ href: tabHref(t.key), label: t.label, active: t.key === tab }))} />
            <Form action="/accounts" className="mb-3 flex w-full flex-wrap justify-end gap-2">
              {tab !== "all" && <input type="hidden" name="type" value={tab} />}
              <FilterSelect name="show" label="Show accounts" prefix="Show: " value={show} options={SHOW} />
              <SearchBox
                placeholder="Search code or name"
                label="Search accounts"
                defaultValue={q}
                className="w-full flex-1 sm:w-80 sm:flex-none"
              />
            </Form>
          </>
        }
      >
        {visible.length === 0 ? (
          <EmptyState title={q ? `No accounts match “${q}”` : "No accounts to show"}>
            {show !== "all" && (
              <Link href={listUrl("/accounts", { type: tab, show: "all", q })} className="underline">
                Show all accounts
              </Link>
            )}
          </EmptyState>
        ) : (
          <ListTable>
            <thead>
              <tr className={listHead}>
                <th className={`${th} w-24`}>Code</th>
                <th className={th}>Account name</th>
                <th className={`${th} w-64`}>Type</th>
                <th className={`${thRight} w-44`}>Balance</th>
                <th className={menuHead}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            {visible.map((g) => (
              <tbody key={g.type} className="divide-y divide-slate-100 border-b border-slate-200">
                <tr className={rowGroup}>
                  <td className={td}></td>
                  <th scope="rowgroup" colSpan={2} className={`${td} text-left font-semibold`}>
                    {GROUP_LABELS[g.type]}
                  </th>
                  <td className={`${tdRight} font-semibold`}>
                    <Amount value={g.total} />
                  </td>
                  <td></td>
                </tr>
                {g.rows.map(({ account: a, depth }) => (
                  <tr key={a.id} className={`${rowClickable} ${a.isActive ? "" : "text-slate-500"}`}>
                    <td className={`${td} tabular-nums`}>{a.code}</td>
                    <td className={td} style={{ paddingLeft: `${1 + depth * 1.25}rem` }}>
                      <Link
                        href={`/accounts/${a.id}`}
                        className={`underline decoration-slate-400 underline-offset-2 hover:decoration-slate-900 ${rowLink} ${
                          a.isPostable ? "" : "font-semibold"
                        }`}
                      >
                        {a.name}
                      </Link>
                    </td>
                    <td className={`${td} text-slate-600`}>
                      <span className="flex flex-wrap items-center gap-1.5">
                        {ACCOUNT_TYPE_LABELS[a.type]}
                        {!a.isPostable && <Badge>Header</Badge>}
                        {a.isCash && <Badge tone="info">Cash</Badge>}
                        {a.isControl && <Badge>Control</Badge>}
                        {!a.isActive && <Badge>Inactive</Badge>}
                      </span>
                    </td>
                    <td className={`${tdRight} ${a.isPostable ? "" : "font-semibold"}`}>
                      <Amount value={rollup(a)} />
                    </td>
                    <td className={menuCell}>
                      <RowMenu label={`${a.code} ${a.name}`} items={[{ href: `/accounts/${a.id}`, label: "Open account" }]} />
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </ListTable>
        )}
      </ListCard>
      <p className="mt-3 text-[13px] text-slate-500">
        Balances are shown in each account&apos;s normal direction and include posted entries only.
      </p>
    </>
  );
}
