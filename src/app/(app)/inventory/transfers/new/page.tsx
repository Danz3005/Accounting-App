import Link from "next/link";
import { inventoryWriteContext } from "@/lib/context";
import { todayIso } from "@/lib/dates";
import { TransferForm } from "@/components/transfer-form";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { activeLocationOptions, stockItemOptions } from "../../form-data";

export const metadata = { title: "New transfer" };

export default async function NewTransferPage() {
  const { db, companyId } = await inventoryWriteContext();
  const [locations, items] = await Promise.all([activeLocationOptions(db, companyId), stockItemOptions(db, companyId)]);
  return (
    <>
      <PageHeader
        back={{ href: "/inventory/transfers", label: "Stock transfers" }}
        title="New stock transfer"
        subtitle="Move stock from one location to another."
      />
      {locations.length < 2 ? (
        <Card>
          <EmptyState title="You need at least two locations">
            <Link href="/inventory/locations" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
              Add a location
            </Link>
          </EmptyState>
        </Card>
      ) : (
        <TransferForm locations={locations} items={items} defaultDate={todayIso()} />
      )}
    </>
  );
}
