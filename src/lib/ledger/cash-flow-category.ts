import type { AccountType, CashFlowCategory } from "@/db/schema";

// Where an account's movements show on the cash flow statement.
//
// Only balance sheet accounts have a category: income and expenses are in net
// profit already. Accounts ticked as cash (`accounts.is_cash`) are the cash itself,
// so their category is not used.

export const CASH_FLOW_LABELS: Record<CashFlowCategory, string> = {
  operating: "Operating",
  investing: "Investing",
  financing: "Financing",
};

export function hasCashFlowCategory(type: AccountType): boolean {
  return type === "asset" || type === "liability" || type === "equity";
}

const INVESTING = [
  "equipment",
  "vehicle",
  "furniture",
  "building",
  "property",
  "machinery",
  "fixed asset",
  "computer",
  "investment",
  "leasehold",
];
const NOT_INVESTING = ["depreciation", "amortisation", "amortization"];
const FINANCING = ["loan", "mortgage", "borrowing", "notes payable"];

/**
 * A sensible starting category, editable afterwards. Kept in step with the
 * backfill in drizzle/0014_banking.sql.
 * - Equity, loans and other borrowing: financing.
 * - Fixed assets and investments: investing. Accumulated depreciation stays
 *   in operating, where it adds the (non-cash) depreciation back to profit.
 * - Everything else (receivables, stock, payables, taxes...): operating.
 */
export function defaultCashFlowCategory(type: AccountType, name: string): CashFlowCategory | null {
  if (!hasCashFlowCategory(type)) return null;
  const n = name.toLowerCase();
  const has = (words: string[]) => words.some((w) => n.includes(w));
  if (type === "equity") return "financing";
  if (type === "liability") return has(FINANCING) ? "financing" : "operating";
  return has(INVESTING) && !has(NOT_INVESTING) ? "investing" : "operating";
}
