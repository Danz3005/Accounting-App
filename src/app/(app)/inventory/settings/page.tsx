import Link from "next/link";
import { inventoryContext } from "@/lib/context";
import { listItems } from "@/lib/catalog/items";
import { getInventorySettings } from "@/lib/inventory";
import { listAccounts } from "@/lib/ledger";
import { money } from "@/lib/money";
import { Card, PageHeader, BoxTitle, ViewOnly } from "@/components/ui";
import { InventorySettingsForm } from "./settings-form";

export const metadata = { title: "Inventory settings" };

export default async function InventorySettingsPage() {
  const { db, companyId, canWrite } = await inventoryContext();
  const [settings, accounts, tracked] = await Promise.all([
    getInventorySettings(db, companyId),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
    listItems(db, companyId, { trackedOnly: true }),
  ]);
  return (
    <>
      <PageHeader
        back={{ href: "/inventory", label: "Inventory" }}
        title="Inventory settings"
        subtitle="The accounts stock documents and invoices post to."
      />
      <section>
        <BoxTitle>Accounts</BoxTitle>
        <Card className="p-5">
          <ViewOnly when={!canWrite}>
            <InventorySettingsForm
              accounts={accounts.map(({ id, code, name, type }) => ({ id, code, name, type }))}
              settings={settings}
              hasStock={tracked.some((i) => money(i.quantityOnHand).gt(0))}
            />
          </ViewOnly>
          <p className="mt-6 text-sm text-slate-500">
            To turn inventory off, go to{" "}
            <Link href="/settings/features" className="underline">
              Settings → Features
            </Link>
            .
          </p>
        </Card>
      </section>
    </>
  );
}
