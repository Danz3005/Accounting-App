import { LedgerError } from "@/lib/ledger/errors";
import { money } from "@/lib/money";

/**
 * An opening document (invoice, bill, credit note or supplier credit note
 * brought over from another system) carries only untaxed lines on the
 * company's opening balance account: its revenue, expense and tax were
 * reported in the old system. It records no tax transactions.
 */
export function assertOpeningLines(
  company: { openingBalanceAccountId: number | null },
  lines: Array<{ accountId: number; taxRate: string; taxCodeId: number | null; itemId?: number | null }>,
) {
  if (!company.openingBalanceAccountId) {
    throw new LedgerError("VALIDATION", "Choose the opening balance account first (Settings, Opening balances).");
  }
  for (const l of lines) {
    if (l.accountId !== company.openingBalanceAccountId || l.taxCodeId || !money(l.taxRate).isZero() || l.itemId) {
      throw new LedgerError("VALIDATION", "An opening balance is one untaxed amount on the opening balance account.");
    }
  }
}
