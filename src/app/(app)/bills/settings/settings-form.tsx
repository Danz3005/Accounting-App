"use client";

import Link from "next/link";
import { useActionState } from "react";
import { updatePurchaseSettingsAction } from "@/app/actions/purchasing";
import { FormError } from "@/components/action-form";
import { btn, input, label, BoxTitle } from "@/components/ui";
import { FormButtons, ModalCancel, ModalFromField } from "@/components/route-modal";

type Option = { id: number; code: string; name: string };

export function BillSettingsForm({
  payable,
  paymentAccount,
  liabilities,
  paymentAccounts,
  taxAccount,
}: {
  payable: number | null;
  paymentAccount: number | null;
  liabilities: Option[];
  paymentAccounts: Option[];
  taxAccount: string | null;
}) {
  const [state, action, pending] = useActionState(updatePurchaseSettingsAction, null);
  return (
    <section>
      <BoxTitle>Accounts</BoxTitle>
      <form action={action} className="max-w-xl space-y-4 rounded-[10px] border border-slate-300 bg-white p-5">
        <ModalFromField />
        <FormError state={state} />
        {state?.ok && (
          <div role="status" className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            Settings saved.
          </div>
        )}
        <div>
          <label className={label} htmlFor="payableAccountId">Accounts Payable</label>
          <select id="payableAccountId" name="payableAccountId" required defaultValue={payable ?? ""} className={input}>
            <option value="">Select a liability account…</option>
            {liabilities.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} · {a.name}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-slate-500">
            Credited with each bill&apos;s total and debited by supplier payments. Stock receipts credited to this account
            become bills automatically. It can&apos;t change while bills are unpaid.
          </p>
        </div>
        <div>
          <label className={label} htmlFor="defaultPaymentAccountId">Pay suppliers from</label>
          <select id="defaultPaymentAccountId" name="defaultPaymentAccountId" defaultValue={paymentAccount ?? ""} className={input}>
            <option value="">Choose on each payment</option>
            {paymentAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} · {a.name}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-slate-500">The usual cash or bank account for supplier payments.</p>
        </div>
        <div className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">
          Tax on bills is reclaimed: it is debited to the sales tax account{" "}
          {taxAccount ? <strong>{taxAccount}</strong> : "(none set)"}, which{" "}
          <Link href="/invoices/settings" className="underline">
            Invoice settings
          </Link>{" "}
          control.
        </div>
        <FormButtons>
          <ModalCancel className={btn.secondary} />
          <button type="submit" disabled={pending} className={btn.primary}>
            {pending ? "Saving…" : "Save settings"}
          </button>
        </FormButtons>
      </form>
    </section>
  );
}
