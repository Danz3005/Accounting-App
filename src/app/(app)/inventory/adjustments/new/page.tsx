import Link from "next/link";
import { inventoryWriteContext } from "@/lib/context";
import { getInventorySettings } from "@/lib/inventory";
import { getOpeningAccount } from "@/lib/opening";
import { todayIso } from "@/lib/dates";
import { AdjustmentForm } from "@/components/adjustment-form";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { activeLocationOptions, offsetAccountOptions, stockItemOptions } from "../../form-data";

export const metadata = { title: "New adjustment" };

export default async function NewAdjustmentPage({ searchParams }: PageProps<"/inventory/adjustments/new">) {
  const { db, companyId } = await inventoryWriteContext();
  const kind = (await searchParams).kind === "opening" ? "opening" : "adjustment";
  const [locations, items, accounts, settings, openingAccount] = await Promise.all([
    activeLocationOptions(db, companyId),
    stockItemOptions(db, companyId),
    offsetAccountOptions(db, companyId),
    getInventorySettings(db, companyId),
    getOpeningAccount(db, companyId),
  ]);
  const defaultOffset =
    kind === "opening"
      ? // Against the opening balance account, like everything else brought over.
        ((accounts.find((a) => a.id === openingAccount?.id) ?? accounts.find((a) => a.type === "equity"))?.id ?? null)
      : settings.adjustmentAccountId;

  return (
    <>
      <PageHeader
        back={{ href: "/inventory/adjustments", label: "Stock adjustments" }}
        title={kind === "opening" ? "Opening stock" : "New stock adjustment"}
        subtitle={
          kind === "opening"
            ? "Record the stock you already hold when you start using inventory."
            : "Record stock that was lost, damaged or found. To correct quantities after counting, use Stock count."
        }
      />
      {items.length === 0 ? (
        <Card>
          <EmptyState title="Add a stocked item first">
            <Link href="/items/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
              Create an item with “Track stock” ticked
            </Link>
          </EmptyState>
        </Card>
      ) : (
        <AdjustmentForm
          key={kind}
          kind={kind}
          locations={locations}
          items={items}
          accounts={accounts}
          defaultOffsetAccountId={defaultOffset}
          defaultDate={todayIso()}
        />
      )}
    </>
  );
}
