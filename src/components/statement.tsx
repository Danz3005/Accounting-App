import Link from "next/link";
import type { StatementSection } from "@/lib/ledger";
import { Amount, td, tdRight } from "@/components/ui";

/** Rows of one financial-statement section: header groups, account lines, subtotals and the section total. */
export function StatementRows({
  section,
  href,
  compare = false,
  totalLabel,
}: {
  section: StatementSection;
  href: (accountId: number) => string;
  compare?: boolean;
  totalLabel?: string;
}) {
  const cols = compare ? 3 : 2;
  return (
    <tbody className="border-t border-neutral-200">
      <tr className="bg-neutral-50">
        <td className={`${td} font-semibold text-neutral-900`} colSpan={cols}>
          {section.title}
        </td>
      </tr>
      {section.groups.length === 0 && (
        <tr>
          <td className={`${td} pl-8 text-neutral-400`} colSpan={cols}>
            Nothing in this period
          </td>
        </tr>
      )}
      {section.groups.map((g) => (
        <GroupRows
          key={g.headerId ?? "none"}
          // A lone group (e.g. everything under the "Income" header) needs no heading of its own.
          group={section.groups.length === 1 ? { ...g, name: null } : g}
          href={href}
          compare={compare}
        />
      ))}
      <tr className="font-semibold">
        <td className={td}>{totalLabel ?? `Total ${section.title.toLowerCase()}`}</td>
        <td className={`${tdRight} border-t border-neutral-300`}>
          <Amount value={section.total} />
        </td>
        {compare && (
          <td className={`${tdRight} border-t border-neutral-300 text-neutral-500`}>
            <Amount value={section.compareTotal ?? "0"} />
          </td>
        )}
      </tr>
    </tbody>
  );
}

function GroupRows({
  group,
  href,
  compare,
}: {
  group: StatementSection["groups"][number];
  href: (accountId: number) => string;
  compare: boolean;
}) {
  const indent = group.name ? "pl-12" : "pl-8";
  return (
    <>
      {group.name && (
        <tr>
          <td className={`${td} pl-8 font-medium text-neutral-600`} colSpan={compare ? 3 : 2}>
            {group.name}
          </td>
        </tr>
      )}
      {group.lines.map((l) => (
        <tr key={l.accountId} className="hover:bg-neutral-50">
          <td className={`${td} ${indent}`}>
            <Link href={href(l.accountId)} className="hover:underline">
              <span className="mr-2 tabular-nums text-neutral-400">{l.code}</span>
              {l.name}
            </Link>
          </td>
          <td className={tdRight}>
            <Amount value={l.amount} />
          </td>
          {compare && (
            <td className={`${tdRight} text-neutral-500`}>
              <Amount value={l.compare ?? "0"} />
            </td>
          )}
        </tr>
      ))}
      {group.name && group.lines.length > 1 && (
        <tr>
          <td className={`${td} pl-8 text-neutral-500`}>Total {group.name.toLowerCase()}</td>
          <td className={`${tdRight} text-neutral-600`}>
            <Amount value={group.total} />
          </td>
          {compare && (
            <td className={`${tdRight} text-neutral-400`}>
              <Amount value={group.compareTotal ?? "0"} />
            </td>
          )}
        </tr>
      )}
    </>
  );
}

/** A bold result line such as Gross profit or Net profit. */
export function StatementResult({
  label,
  amount,
  compare,
  double = false,
}: {
  label: string;
  amount: string;
  compare?: string | null;
  double?: boolean;
}) {
  const rule = double ? "border-b-4 border-double border-neutral-400" : "";
  return (
    <tbody>
      <tr className="border-t-2 border-neutral-300 bg-neutral-50 font-semibold text-neutral-900">
        <td className={td}>{label}</td>
        <td className={`${tdRight} ${rule}`}>
          <Amount value={amount} />
        </td>
        {compare !== undefined && (
          <td className={`${tdRight} ${rule} text-neutral-500`}>
            <Amount value={compare ?? "0"} />
          </td>
        )}
      </tr>
    </tbody>
  );
}
