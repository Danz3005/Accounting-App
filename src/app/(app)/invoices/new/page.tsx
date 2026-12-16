import Link from "next/link";
import { writeContext } from "@/lib/context";
import { todayIso } from "@/lib/dates";
import { InvoiceForm } from "@/components/invoice-form";
import { EmptyState, Card, PageHeader } from "@/components/ui";
import { invoiceFormData } from "../form-data";

export const metadata = { title: "New invoice" };

export default async function NewInvoicePage({ searchParams }: PageProps<"/invoices/new">) {
  const ctx = await writeContext();
  const data = await invoiceFormData(ctx);
  const requested = Number((await searchParams).customer);
  const customerId = data.customers.some((c) => c.id === requested) ? requested : null;
  const today = todayIso();

  return (
    <>
      <PageHeader
        back={{ href: "/invoices", label: "Invoices" }}
        title="New invoice"
        subtitle="Save it as a draft to finish later, or issue it to post it to the ledger."
      />
      {data.customers.length === 0 ? (
        <Card>
          <EmptyState title="Add a customer first">
            <Link href="/customers/new?returnTo=invoice" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
              Create a customer
            </Link>
          </EmptyState>
        </Card>
      ) : (
        <InvoiceForm
          key={customerId ?? "none"}
          {...data}
          defaultDate={today}
          initial={
            customerId
              ? { customerId, issueDate: today, dueDate: "", reference: "", notes: "", lines: [] }
              : undefined
          }
        />
      )}
    </>
  );
}
