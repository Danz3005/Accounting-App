import Link from "next/link";
import type { LedgerCheckRow } from "@/lib/assets";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { WarningIcon } from "@/components/icons";
import { Amount, TableScroll, td, tdRight, th, thRight } from "@/components/ui";

/**
 * The register against the ledger. Nothing is shown when they agree. A
 * difference is not an error in the app: the register only depreciates, so a
 * purchase or sale not yet in the books (or not yet in the register) shows here.
 */
export function LedgerCheck({ check, reconciles, asOf }: { check: LedgerCheckRow[]; reconciles: boolean; asOf: string }) {
  if (reconciles) return null;
  const off = check.filter((c) => !money(c.difference).isZero());
  return (
    <div role="status" className="mb-5 rounded-[10px] border-[1.5px] border-slate-900 bg-white text-sm text-slate-900">
      <p className="flex items-start gap-2 px-4 pt-3">
        <WarningIcon size={16} className="mt-0.5 flex-none" />
        The register does not match the ledger on {formatDate(asOf)}. Each asset&apos;s purchase should be on its asset
        account (a bill or a journal entry), and a sale or scrapping is a journal entry that takes its cost and accumulated
        depreciation out.
      </p>
      <TableScroll className="mt-2">
        <table className="w-full">
          <thead className="border-b border-slate-200">
            <tr>
              <th className={th}>Account</th>
              <th className={th}>Holds</th>
              <th className={thRight}>Register</th>
              <th className={thRight}>Ledger</th>
              <th className={thRight}>Difference</th>
            </tr>
          </thead>
          <tbody>
            {off.map((c) => (
              <tr key={`${c.accountId}-${c.kind}`} className="border-t border-slate-100">
                <td className={td}>
                  <Link href={`/accounts/${c.accountId}`} className="underline">
                    {c.code} · {c.name}
                  </Link>
                </td>
                <td className={td}>{c.kind === "cost" ? "Cost" : "Accumulated depreciation"}</td>
                <td className={tdRight}>
                  <Amount value={c.register} />
                </td>
                <td className={tdRight}>
                  <Amount value={c.ledger} />
                </td>
                <td className={tdRight}>
                  <Amount value={c.difference} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </div>
  );
}
