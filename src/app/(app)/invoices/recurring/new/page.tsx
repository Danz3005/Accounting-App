import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { todayIso } from "@/lib/dates";
import { InvoiceForm } from "@/components/invoice-form";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { invoiceFormData } from "../../form-data";

export const metadata = { title: "New recurring invoice" };

export default async function NewRecurringPage({ searchParams }: PageProps<"/invoices/recurring/new">) {
  const { db, companyId, inventory } = await ledgerContext();
  const data = await invoiceFormData(db, companyId, inventory);
  const requested = Number((await searchParams).customer);
  const customerId = data.customers.some((c) => c.id === requested) ? requested : null;
  const today = todayIso();

  return (
    <>
      <PageHeader
        back={{ href: "/invoices/recurring", label: "Recurring invoices" }}
        title="New recurring invoice"
        subtitle="Dates are counted from the first invoice, so a schedule on the 31st uses each month's last day."
      />
      {data.customers.length === 0 ? (
        <Card>
          <EmptyState title="Add a customer first">
            <Link href="/customers/new" className="font-medium text-slate-900 underline">
              Create a customer
            </Link>
          </EmptyState>
        </Card>
      ) : (
        <InvoiceForm
          mode="recurring"
          {...data}
          defaultDate={today}
          recurring={{ name: "", frequency: "monthly", intervalCount: "1", endDate: "", dueDays: "30", locked: false }}
          initial={customerId ? { customerId, issueDate: today, dueDate: "", reference: "", notes: "", lines: [] } : undefined}
        />
      )}
    </>
  );
}
