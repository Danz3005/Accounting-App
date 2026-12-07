import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";

/** Shown on a payment form opened from a bank statement row. */
export function BankRowNotice({
  row,
  verb,
}: {
  row: { date: string; amount: string; description: string };
  verb: "received" | "paid";
}) {
  return (
    <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
      From the bank statement: <span className="font-medium">{formatMoney(row.amount)}</span> {verb} on {formatDate(row.date)} ·{" "}
      {row.description}. Keep the date, amount and bank account as they are, and this payment is matched to the statement row
      when you save.
    </div>
  );
}
