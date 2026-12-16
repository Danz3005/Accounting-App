import { inventoryContext } from "@/lib/context";
import { listLocations } from "@/lib/inventory";
import { Card, PageHeader, BoxTitle, ViewOnly } from "@/components/ui";
import { InventoryTabs } from "../subnav";
import { LocationRow, NewLocationForm } from "./locations-forms";

export const metadata = { title: "Locations" };

export default async function LocationsPage() {
  const { db, companyId, canWrite } = await inventoryContext();
  const locations = await listLocations(db, companyId);
  return (
    <>
      <PageHeader title="Locations" subtitle="Warehouses, shops, vans: anywhere you keep stock." />
      <InventoryTabs current="/inventory/locations" />
      {canWrite && (
        <section>
          <BoxTitle>New location</BoxTitle>
          <Card className="mb-6 p-4">
            <NewLocationForm />
          </Card>
        </section>
      )}
      <BoxTitle count={locations.length}>All locations</BoxTitle>
      <Card className="divide-y divide-slate-100">
        {locations.map((l) => (
          <ViewOnly key={`${l.id}-${l.name}-${l.isActive}`} when={!canWrite}>
            <LocationRow location={l} />
          </ViewOnly>
        ))}
      </Card>
      <p className="mt-3 text-sm text-neutral-500">
        A location can be deactivated once it holds no stock. Codes can&apos;t change once created.
      </p>
    </>
  );
}
