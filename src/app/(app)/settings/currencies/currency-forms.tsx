"use client";

import { useActionState } from "react";
import {
  addCurrencyAction,
  deleteRateAction,
  removeCurrencyAction,
  setRateAction,
  updateFxAccountsAction,
} from "@/app/actions/currency";
import { ActionButton, FormError } from "@/components/action-form";
import { AccountSelect, type AccountOption } from "@/components/account-select";
import { btn, input, label } from "@/components/ui";

export function AddCurrencyForm({ options }: { options: Array<{ code: string; name: string }> }) {
  const [state, action, pending] = useActionState(addCurrencyAction, null);
  return (
    <form action={action} className="space-y-3">
      <FormError state={state} />
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-56">
          <label className={label} htmlFor="add-currency">Add a currency</label>
          <select id="add-currency" name="currency" required defaultValue="" className={input}>
            <option value="" disabled>
              Choose…
            </option>
            {options.map((o) => (
              <option key={o.code} value={o.code}>
                {o.code} · {o.name}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" disabled={pending} className={btn.primary}>
          {pending ? "Adding…" : "Add currency"}
        </button>
      </div>
    </form>
  );
}

export function RemoveCurrencyButton({ currency }: { currency: string }) {
  return (
    <ActionButton
      action={removeCurrencyAction.bind(null, currency)}
      variant="danger"
      confirm={`Remove ${currency}? Its rates are deleted with it.`}
    >
      Remove
    </ActionButton>
  );
}

export function RateForm({ currencies, baseCurrency, today }: { currencies: string[]; baseCurrency: string; today: string }) {
  const [state, action, pending] = useActionState(setRateAction, null);
  const v = state?.values ?? {};
  return (
    <form key={JSON.stringify(state?.values ?? null)} action={action} className="space-y-3">
      <FormError state={state} />
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className={label} htmlFor="rate-currency">Currency</label>
          <select id="rate-currency" name="currency" defaultValue={v.currency ?? currencies[0]} className={input}>
            {currencies.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="rate-date">From date</label>
          <input id="rate-date" name="date" type="date" required defaultValue={v.date ?? today} className={input} />
        </div>
        <div>
          <label className={label} htmlFor="rate-value">{baseCurrency} for 1 unit</label>
          <input
            id="rate-value"
            name="rate"
            inputMode="decimal"
            required
            placeholder="1.0850"
            defaultValue={v.rate ?? ""}
            className={`${input} w-36 text-right tabular-nums`}
          />
        </div>
        <button type="submit" disabled={pending} className={btn.primary}>
          {pending ? "Saving…" : "Save rate"}
        </button>
      </div>
      <p className="text-xs text-neutral-500">
        A rate applies from its date until the next one. Saving a rate for a date that already has one replaces it.
      </p>
    </form>
  );
}

export function DeleteRateButton({ rateId, what }: { rateId: number; what: string }) {
  return (
    <ActionButton action={deleteRateAction.bind(null, rateId)} variant="ghost" confirm={`Delete the rate of ${what}?`}>
      Delete
    </ActionButton>
  );
}

export function FxAccountsForm({
  accounts,
  gainLossId,
  unrealisedId,
}: {
  accounts: AccountOption[];
  gainLossId: number | null;
  unrealisedId: number | null;
}) {
  const [state, action, pending] = useActionState(updateFxAccountsAction, null);
  return (
    <form action={action} className="max-w-2xl space-y-4">
      <FormError state={state} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <AccountSelect
          name="fxGainLossAccountId"
          title="Exchange gains and losses"
          accounts={accounts}
          defaultValue={gainLossId}
          help="When an invoice or bill is settled at a different rate than it was booked at."
          required
        />
        <AccountSelect
          name="fxUnrealisedAccountId"
          title="Unrealised gains and losses"
          accounts={accounts}
          defaultValue={unrealisedId}
          help="Posted by revaluation of open foreign balances."
          required
        />
      </div>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className={btn.secondary}>
          {pending ? "Saving…" : "Save accounts"}
        </button>
        {state?.ok && <span className="text-sm text-emerald-700">Saved.</span>}
      </div>
    </form>
  );
}
