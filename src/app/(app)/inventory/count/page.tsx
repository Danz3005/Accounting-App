import Link from "next/link";
import { inventoryWriteContext } from "@/lib/context";
import { countSheet } from "@/lib/inventory";
import { todayIso } from "@/lib/dates";
import { btn, Card, EmptyState, input, label, PageHeader } from "@/components/ui";
import { activeLocationOptions } from "../form-data";
import { InventoryTabs } from "../subnav";
import { CountForm } from "./count-form";

export const metadata = { title: "Stock count" };

export default async function CountPage({ searchParams }: PageProps<"/inventory/count">) {
  const { db, companyId } = await inventoryWriteContext();
  const locations = await activeLocationOptions(db, companyId);
  const requested = Number((await searchParams).location);
  const location = locations.find((l) => l.id === requested) ?? locations[0];
  const rows = location ? await countSheet(db, companyId, location.id) : [];

  return (
    <>
      <PageHeader title="Stock count" subtitle="Tally up what is on the shelves and correct the records in one go." />
      <InventoryTabs current="/inventory/count" />
      {locations.length > 1 && (
        <form className="mb-4 flex items-end gap-2">
          <div>
            <label className={label} htmlFor="count-location">Location</label>
            <select id="count-location" name="location" defaultValue={location?.id} className={input}>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className={btn.secondary}>
            Load sheet
          </button>
        </form>
      )}
      {!location || rows.length === 0 ? (
        <Card>
          <EmptyState title="Nothing to count yet">
            <Link href="/items/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
              Create a stocked item
            </Link>
          </EmptyState>
        </Card>
      ) : (
        <>
          <p className="mb-3 text-sm text-neutral-600">
            Counting <strong>{location.name}</strong>. Expected quantities are as of now.
          </p>
          <CountForm key={location.id} locationId={location.id} rows={rows} defaultDate={todayIso()} />
        </>
      )}
    </>
  );
}
