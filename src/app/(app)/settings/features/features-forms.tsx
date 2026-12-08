"use client";

import { useActionState } from "react";
import { disableInventoryAction, enableInventoryAction } from "@/app/actions/inventory";
import { ActionButton, FormError } from "@/components/action-form";
import { AccountSelect, type AccountOption } from "@/components/account-select";
import { btn } from "@/components/ui";
import type { InventorySettings } from "@/lib/inventory/module";

export function EnableInventoryForm({ accounts, settings }: { accounts: AccountOption[]; settings: InventorySettings }) {
  const [state, action, pending] = useActionState(enableInventoryAction, null);
  return (
    <form action={action} className="max-w-2xl space-y-4">
      <FormError state={state} />
      <InventoryAccountFields accounts={accounts} settings={settings} />
      <button type="submit" disabled={pending} className={btn.primary}>
        {pending ? "Turning on…" : "Turn on inventory"}
      </button>
    </form>
  );
}

export function DisableInventoryButton() {
  return (
    <ActionButton
      action={disableInventoryAction}
      variant="danger"
      confirm="Turn inventory off? All history is kept. This needs every item's stock at zero."
    >
      Turn off
    </ActionButton>
  );
}

/** The four inventory account pickers, shared by the enable form and inventory settings. */
export function InventoryAccountFields({
  accounts,
  settings,
  lockInventory = false,
}: {
  accounts: AccountOption[];
  settings: InventorySettings;
  /** The inventory account can't change while stock is held. */
  lockInventory?: boolean;
}) {
  const of = (type: AccountOption["type"]) => accounts.filter((a) => a.type === type);
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {lockInventory && <input type="hidden" name="inventoryAccountId" value={settings.inventoryAccountId ?? ""} />}
        <AccountSelect
          name="inventoryAccountId"
          disabled={lockInventory}
          title="Inventory (asset)"
          accounts={of("asset")}
          defaultValue={settings.inventoryAccountId}
          help={lockInventory ? "Can't change while stock is on hand." : "Holds the value of stock on hand."}
          required
        />
        <AccountSelect
          name="cogsAccountId"
          title="Cost of goods sold (expense)"
          accounts={of("expense")}
          defaultValue={settings.cogsAccountId}
          help="Debited with the cost of stock sold on invoices."
          required
        />
        <AccountSelect
          name="adjustmentAccountId"
          title="Inventory adjustments (expense)"
          accounts={of("expense")}
          defaultValue={settings.adjustmentAccountId}
          help="Shrinkage, damage and stock count differences."
          required
        />
        <AccountSelect
          name="payableAccountId"
          title="Accounts payable (liability)"
          accounts={of("liability")}
          defaultValue={settings.payableAccountId}
          help="Default for stock received on credit."
          emptyLabel="None"
        />
    </div>
  );
}
