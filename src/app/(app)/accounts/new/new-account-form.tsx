"use client";

import { useActionState, useState } from "react";
import { createAccountAction } from "@/app/actions/ledger";
import { ACCOUNT_TYPES, type AccountType } from "@/db/schema";
import { FormError, submitWithoutReset } from "@/components/action-form";
import { FormButtons, ModalCancel, ModalFromField, useRouteModal } from "@/components/route-modal";
import { btn, input, label, BoxTitle } from "@/components/ui";

const TYPE_HELP: Record<AccountType, string> = {
  asset: "What the business owns (cash, receivables, equipment). Increases with debits.",
  liability: "What the business owes (payables, loans). Increases with credits.",
  equity: "The owners' stake (capital, retained earnings). Increases with credits.",
  income: "Revenue earned. Increases with credits.",
  expense: "Costs incurred. Increases with debits.",
};

export function NewAccountForm({
  headers,
}: {
  headers: Array<{ id: number; code: string; name: string; type: AccountType }>;
}) {
  const modal = useRouteModal();
  const [state, action, pending] = useActionState(createAccountAction, null);
  const [type, setType] = useState<AccountType>("asset");
  const parents = headers.filter((h) => h.type === type);

  return (
    <section>
      <BoxTitle>Account details</BoxTitle>
      {/* Submitted without React's reset: a refused save keeps what was typed, the chosen type included. */}
      <form
        onSubmit={submitWithoutReset(action)}
        className={`space-y-4 rounded-[10px] border border-slate-300 bg-white p-5 ${modal ? "" : "max-w-xl"}`}
      >
        <ModalFromField />
        <FormError state={state} />
        <div className="grid grid-cols-3 gap-4">
          <div>
            <label className={label} htmlFor="code">Code</label>
            <input id="code" name="code" required maxLength={20} placeholder="e.g. 1030" className={input} />
          </div>
          <div className="col-span-2">
            <label className={label} htmlFor="name">Name</label>
            <input id="name" name="name" required maxLength={200} className={input} />
          </div>
        </div>
        <div>
          <label className={label} htmlFor="type">Type</label>
          <select
            id="type"
            name="type"
            value={type}
            onChange={(e) => setType(e.target.value as AccountType)}
            className={`${input} capitalize`}
          >
            {ACCOUNT_TYPES.map((t) => (
              <option key={t} value={t} className="capitalize">
                {t}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-slate-500">{TYPE_HELP[type]}</p>
        </div>
        <div>
          <label className={label} htmlFor="parentId">Parent (header account)</label>
          <select id="parentId" name="parentId" key={type} className={input} defaultValue={parents[0]?.id ?? ""}>
            <option value="">None (top level)</option>
            {parents.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} · {p.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="description">Description</label>
          <input id="description" name="description" maxLength={500} className={input} />
        </div>
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input type="checkbox" name="isHeader" className="mt-0.5" />
          <span>
            Header account
            <span className="block text-xs text-slate-500">
              Groups other accounts and cannot be posted to. Code, type and header status cannot change later.
            </span>
          </span>
        </label>
        <FormButtons>
          <ModalCancel className={btn.secondary} />
          <button type="submit" disabled={pending} className={btn.primary}>
            {pending ? "Creating…" : "Create account"}
          </button>
        </FormButtons>
      </form>
    </section>
  );
}
