import { can } from "@/lib/auth/permissions";
import { ledgerContext } from "@/lib/context";
import { listAccounts } from "@/lib/ledger";
import { accountNet, getInventorySettings } from "@/lib/inventory";
import { INVENTORY_ENABLED } from "@/lib/inventory/enabled";
import { formatMoney, money } from "@/lib/money";
import { Badge, Card, PageHeader } from "@/components/ui";
import { DisableInventoryButton, EnableInventoryForm } from "./features-forms";
import { SettingsTabs } from "../subnav";

export const metadata = { title: "Features" };

export default async function FeaturesPage() {
  const { db, companyId, role, inventory } = await ledgerContext();
  // Inventory is the only optional module, and it is switched off for now (src/lib/inventory/enabled.ts).
  if (!INVENTORY_ENABLED) {
    return (
      <>
        <PageHeader
          title="Features"
          subtitle="The ledger, invoicing, purchases and the product & service catalog are always on."
        />
        <SettingsTabs current="/settings/features" role={role} />
        <Card className="p-5">
          <p className="text-sm text-slate-600">There are no optional modules to switch on.</p>
        </Card>
      </>
    );
  }
  const [settings, accounts] = await Promise.all([
    getInventorySettings(db, companyId),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
  ]);
  const existingBalance = settings.inventoryAccountId ? await accountNet(db, companyId, settings.inventoryAccountId) : "0";
  const options = accounts.map(({ id, code, name, type }) => ({ id, code, name, type }));
  const isOwner = can(role, "features.manage");

  return (
    <>
      <PageHeader
        title="Features"
        subtitle="Turn on only what this business needs. The ledger, invoicing and the product & service catalog are always on."
      />
      <SettingsTabs current="/settings/features" role={role} />
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              Inventory {inventory ? <Badge tone="green">On</Badge> : <Badge>Off</Badge>}
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              For businesses that buy and sell physical goods: retail, wholesale, distribution, manufacturing. Tracks stock
              per location with weighted-average cost, and records stock receipts, transfers, adjustments and stock counts.
              Invoices that sell stocked items also post the cost of goods sold.
            </p>
            <ul className="mt-2 list-disc pl-5 text-sm text-slate-600">
              <li>The Inventory account becomes a control account: only stock documents and invoices post to it.</li>
              <li>Selling more than you have in stock is blocked.</li>
              <li>Services, consulting and non-profit books don&apos;t need it and are unaffected.</li>
            </ul>
          </div>
          {inventory && isOwner && <DisableInventoryButton />}
        </div>

        {!inventory && isOwner && (
          <div className="mt-5 border-t border-slate-200 pt-5">
            {!money(existingBalance).isZero() && (
              <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                The inventory account already holds {formatMoney(existingBalance)} from manual journal entries. After turning
                inventory on, record that stock with an <strong>opening stock</strong> adjustment marked &ldquo;already in the
                ledger&rdquo;, so the stock records match the ledger.
              </div>
            )}
            <EnableInventoryForm accounts={options} settings={settings} />
          </div>
        )}
        {!isOwner && <p className="mt-4 text-sm text-slate-500">Only owners can switch modules on and off.</p>}
      </Card>
    </>
  );
}
