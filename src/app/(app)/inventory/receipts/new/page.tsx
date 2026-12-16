import Link from "next/link";
import { inventoryWriteContext } from "@/lib/context";
import { todayIso } from "@/lib/dates";
import { ReceiptForm } from "@/components/receipt-form";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { receiptFormData } from "../../form-data";

export const metadata = { title: "Receive stock" };

export default async function NewReceiptPage({ searchParams }: PageProps<"/inventory/receipts/new">) {
  const ctx = await inventoryWriteContext();
  const data = await receiptFormData(ctx);
  const requested = Number((await searchParams).supplier);
  const supplierId = data.suppliers.some((s) => s.id === requested) ? requested : null;
  const missing =
    data.suppliers.length === 0
      ? { title: "Add a supplier first", href: "/suppliers/new?returnTo=receipt", link: "Create a supplier" }
      : data.items.length === 0
        ? { title: "Add a stocked item first", href: "/items/new", link: "Create an item with “Track stock” ticked" }
        : null;

  return (
    <>
      <PageHeader
        back={{ href: "/inventory/receipts", label: "Stock receipts" }}
        title="Receive stock"
        subtitle="Record a delivery. Save it as a draft, or post it to add the stock."
      />
      {missing ? (
        <Card>
          <EmptyState title={missing.title}>
            <Link href={missing.href} className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
              {missing.link}
            </Link>
          </EmptyState>
        </Card>
      ) : (
        <ReceiptForm key={supplierId ?? "none"} {...data} defaultDate={todayIso()} initial={{ supplierId }} />
      )}
    </>
  );
}
