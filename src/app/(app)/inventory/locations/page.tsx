import { inventoryContext } from "@/lib/context";
import { listLocations } from "@/lib/inventory";
import { Card, PageHeader } from "@/components/ui";
import { InventoryTabs } from "../subnav";
import { LocationRow, NewLocationForm } from "./locations-forms";

export const metadata = { title: "Locations" };

export default async function LocationsPage() {
  const { db, companyId } = await inventoryContext();
  const locations = await listLocations(db, companyId);
  return (
    <>
      <PageHeader title="Locations" subtitle="Warehouses, shops, vans: anywhere you keep stock." />
      <InventoryTabs current="/inventory/locations" />
      <Card className="mb-6 p-4">
        <NewLocationForm />
      </Card>
      <Card className="divide-y divide-slate-100">
        {locations.map((l) => (
          <LocationRow key={`${l.id}-${l.name}-${l.isActive}`} location={l} />
        ))}
      </Card>
      <p className="mt-3 text-sm text-slate-500">
        A location can be deactivated once it holds no stock. Codes can&apos;t change once created.
      </p>
    </>
  );
}
