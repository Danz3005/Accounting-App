import Link from "next/link";
import { writeContext } from "@/lib/context";
import { todayIso } from "@/lib/dates";
import { BillForm } from "@/components/bill-form";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { billFormData } from "../form-data";

export const metadata = { title: "New bill" };

export default async function NewBillPage({ searchParams }: PageProps<"/bills/new">) {
  const ctx = await writeContext();
  const data = await billFormData(ctx);
  const requested = Number((await searchParams).supplier);
  const supplierId = data.suppliers.some((s) => s.id === requested) ? requested : null;
  const today = todayIso();
  return (
    <>
      <PageHeader
        back={{ href: "/bills", label: "Bills" }}
        title="New bill"
        subtitle="Enter a supplier's invoice. Stock bought on account comes in through a stock receipt instead."
      />
      {data.suppliers.length === 0 ? (
        <Card>
          <EmptyState title="Add a supplier first">
            <Link href="/suppliers/new?returnTo=bill" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
              Create a supplier
            </Link>
          </EmptyState>
        </Card>
      ) : (
        <BillForm
          key={supplierId ?? "none"}
          {...data}
          defaultDate={today}
          initial={supplierId ? { supplierId, billDate: today, dueDate: "", supplierReference: "", notes: "", lines: [] } : undefined}
        />
      )}
    </>
  );
}
