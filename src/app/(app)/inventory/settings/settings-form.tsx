"use client";

import { useActionState } from "react";
import { updateInventorySettingsAction } from "@/app/actions/inventory";
import { FormError } from "@/components/action-form";
import type { AccountOption } from "@/components/account-select";
import { btn } from "@/components/ui";
import type { InventorySettings } from "@/lib/inventory/module";
import { InventoryAccountFields } from "../../settings/features/features-forms";
import { FormButtons, ModalCancel, ModalFromField } from "@/components/route-modal";

export function InventorySettingsForm({
  accounts,
  settings,
  hasStock,
}: {
  accounts: AccountOption[];
  settings: InventorySettings;
  hasStock: boolean;
}) {
  const [state, action, pending] = useActionState(updateInventorySettingsAction, null);
  return (
    <form action={action} className="max-w-2xl space-y-4">
      <ModalFromField />
      <FormError state={state} />
      {state?.ok && (
        <div role="status" className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          Settings saved.
        </div>
      )}
      <InventoryAccountFields accounts={accounts} settings={settings} lockInventory={hasStock} />
      <FormButtons>
        <ModalCancel className={btn.secondary} />
        <button type="submit" disabled={pending} className={btn.primary}>
          {pending ? "Saving…" : "Save settings"}
        </button>
      </FormButtons>
    </form>
  );
}
