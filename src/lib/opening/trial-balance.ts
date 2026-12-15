import Decimal from "decimal.js";
import { parseAmount } from "@/lib/imports/values";
import { parseCsv, unguardCell } from "@/lib/csv";

// Reading the old system's trial balance from a CSV file, to fill in the
// opening balances form. Pure (it runs in the browser): nothing is posted
// from here. The form shows what was read and posts it like typed balances.

export interface TrialBalanceFile {
  /** Account id → the one side its balance is on, as text for the form. */
  balances: Record<number, { debit: string; credit: string }>;
  /** Codes in the file that are not in the chart of accounts. */
  unknown: string[];
  /** Codes of accounts that are not typed as opening balances (receivable, payable, stock, the opening account). */
  excluded: string[];
  error: string | null;
}

const HINTS = {
  code: /^(account\s*)?(code|no\.?|number|#)$|^account$/i,
  debit: /debit|^dr\.?$/i,
  credit: /credit|^cr\.?$/i,
  balance: /balance|amount/i,
};

const plain = (d: Decimal) => d.toFixed(Math.max(2, d.decimalPlaces()));

/**
 * Reads a trial balance: a column with the account code, and either Debit
 * and Credit columns or one Balance column (a debit balance is positive).
 * Rows of one account are added up; zero balances are left out.
 */
export function readTrialBalance(
  text: string,
  accounts: Array<{ id: number; code: string }>,
  excludedCodes: string[] = [],
): TrialBalanceFile {
  const out: TrialBalanceFile = { balances: {}, unknown: [], excluded: [], error: null };
  const cells = parseCsv(text).filter((r) => r.some((c) => c.trim() !== ""));
  const header = (cells[0] ?? []).map((c) => c.trim());
  const find = (re: RegExp) => header.findIndex((c) => re.test(c));
  const [code, debit, credit] = [find(HINTS.code), find(HINTS.debit), find(HINTS.credit)];
  const balance = debit >= 0 && credit >= 0 ? -1 : find(HINTS.balance);
  if (code < 0 || ((debit < 0 || credit < 0) && balance < 0)) {
    out.error = "The first row needs a column named Code (the account code), and Debit and Credit columns or one Balance column.";
    return out;
  }
  const amountCells = cells.slice(1).flatMap((r) => (balance >= 0 ? [r[balance]] : [r[debit], r[credit]]).map((c) => (c ?? "").trim()));
  // 1.234,56 or 12,5: a comma followed by one or two digits at the end, and never a point there.
  const decimal = amountCells.some((c) => /,\d{1,2}\)?$/.test(c)) && !amountCells.some((c) => /\.\d{1,2}\)?$/.test(c)) ? "," : ".";

  const byCode = new Map(accounts.map((a) => [a.code.toLowerCase(), a.id]));
  const left = new Set(excludedCodes.map((c) => c.toLowerCase()));
  const net = new Map<number, Decimal>();
  for (const [index, r] of cells.slice(1).entries()) {
    const raw = unguardCell((r[code] ?? "").trim());
    if (!raw) continue;
    let amount: Decimal;
    try {
      const read = (i: number) => new Decimal(parseAmount(r[i] ?? "", decimal) ?? 0);
      amount = balance >= 0 ? read(balance) : read(debit).minus(read(credit));
    } catch {
      out.error = `Row ${index + 2}: the amount of account ${raw} is not a number.`;
      return out;
    }
    if (amount.isZero()) continue;
    // "1020 Bank Account" in one cell: the code is the first word.
    const key = [raw.toLowerCase(), raw.split(/\s+/)[0].toLowerCase()].find((k) => byCode.has(k) || left.has(k));
    if (!key) out.unknown.push(raw);
    else if (left.has(key)) out.excluded.push(raw.split(/\s+/)[0]);
    else net.set(byCode.get(key)!, (net.get(byCode.get(key)!) ?? new Decimal(0)).plus(amount));
  }
  for (const [id, amount] of net) {
    if (amount.isZero()) continue;
    out.balances[id] = amount.gt(0) ? { debit: plain(amount), credit: "" } : { debit: "", credit: plain(amount.neg()) };
  }
  out.unknown = [...new Set(out.unknown)];
  out.excluded = [...new Set(out.excluded)];
  if (!out.error && Object.keys(out.balances).length === 0 && out.unknown.length === 0 && out.excluded.length === 0) {
    out.error = "The file has no balances.";
  }
  return out;
}
