import Link from "next/link";
import type { LedgerCheckRow } from "@/lib/assets";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { Amount, td, tdRight, th, thRight } from "@/components/ui";

/**
 * The register against the ledger. Nothing is shown when they agree. A
 * difference is not an error in the app: the register only depreciates, so a
 * purchase or sale not yet in the books (or not yet in the register) shows here.
 */
export function LedgerCheck({ check, reconciles, asOf }: { check: LedgerCheckRow[]; reconciles: boolean; asOf: string }) {
  if (reconciles) return null;
  const off = check.filter((c) => !money(c.difference).isZero());
  return (
    <div className="mb-4 overflow-x-auto rounded-md border border-amber-200 bg-amber-50 text-sm text-amber-900">
      <p className="px-4 pt-3">
        The register does not match the ledger on {formatDate(asOf)}. Each asset&apos;s purchase should be on its asset
        account (a bill or a journal entry), and a sale or scrapping is a journal entry that takes its cost and accumulated
        depreciation out.
      </p>
      <table className="mt-2 w-full">
        <thead>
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
            <tr key={`${c.accountId}-${c.kind}`} className="border-t border-amber-200">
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
    </div>
  );
}
