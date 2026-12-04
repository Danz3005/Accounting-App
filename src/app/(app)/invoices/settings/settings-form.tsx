"use client";

import { useActionState } from "react";
import { updateInvoiceSettingsAction } from "@/app/actions/invoicing";
import { FormError } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

type Option = { id: number; code: string; name: string };

export function SettingsForm({
  receivable,
  salesTax,
  deposit,
  assets,
  depositAccounts,
  liabilities,
}: {
  receivable: number | null;
  salesTax: number | null;
  deposit: number | null;
  assets: Option[];
  depositAccounts: Option[];
  liabilities: Option[];
}) {
  const [state, action, pending] = useActionState(updateInvoiceSettingsAction, null);
  return (
    <form action={action} className="max-w-xl space-y-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <FormError state={state} />
      {state?.ok && (
        <div role="status" className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          Settings saved.
        </div>
      )}
      <div>
        <label className={label} htmlFor="receivableAccountId">Accounts Receivable</label>
        <select id="receivableAccountId" name="receivableAccountId" required defaultValue={receivable ?? ""} className={input}>
          <option value="">Select an asset account…</option>
          {assets.map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} · {a.name}
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-slate-500">Debited with the invoice total when an invoice is issued.</p>
      </div>
      <div>
        <label className={label} htmlFor="salesTaxAccountId">Sales tax payable</label>
        <select id="salesTaxAccountId" name="salesTaxAccountId" defaultValue={salesTax ?? ""} className={input}>
          <option value="">None (no tax on invoices)</option>
          {liabilities.map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} · {a.name}
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-slate-500">Credited with the tax on each invoice and debited with the tax reclaimed on bills. Required for invoices and bills with tax.</p>
      </div>
      <div>
        <label className={label} htmlFor="defaultDepositAccountId">Deposit payments to</label>
        <select id="defaultDepositAccountId" name="defaultDepositAccountId" defaultValue={deposit ?? ""} className={input}>
          <option value="">Choose on each payment</option>
          {depositAccounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} · {a.name}
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-slate-500">The usual cash or bank account for customer payments. You can pick another on each payment.</p>
      </div>
      <p className="text-xs text-slate-500">
        Each line&apos;s revenue account (an income account) is credited with the line amount.
      </p>
      <button type="submit" disabled={pending} className={btn.primary}>
        {pending ? "Saving…" : "Save settings"}
      </button>
    </form>
  );
}
