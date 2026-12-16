import Link from "next/link";
import { writeContext } from "@/lib/context";
import { todayIso } from "@/lib/dates";
import { InvoiceForm } from "@/components/invoice-form";
import { Card, EmptyState } from "@/components/ui";
import { invoiceFormData } from "../form-data";

/** The new-invoice form, shown in a pop-up over the invoice list (opened from the list, or at /invoices/new). */
export async function NewInvoiceContent({ customer }: { customer?: string | string[] }) {
  const ctx = await writeContext();
  const data = await invoiceFormData(ctx);
  const requested = Number(customer);
  const customerId = data.customers.some((c) => c.id === requested) ? requested : null;
  const today = todayIso();

  if (data.customers.length === 0) {
    return (
      <Card>
        <EmptyState title="Add a customer first">
          <Link href="/customers/new?returnTo=invoice" className="font-medium text-slate-900 underline">
            Create a customer
          </Link>
        </EmptyState>
      </Card>
    );
  }
  return (
    <InvoiceForm
      key={customerId ?? "none"}
      {...data}
      defaultDate={today}
      initial={
        customerId ? { customerId, issueDate: today, dueDate: "", reference: "", notes: "", lines: [] } : undefined
      }
    />
  );
}
