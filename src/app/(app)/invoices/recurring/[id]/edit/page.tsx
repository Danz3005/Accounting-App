import { ledgerContext } from "@/lib/context";
import { todayIso } from "@/lib/dates";
import { getRecurring } from "@/lib/invoicing";
import { orNotFound, parseId } from "@/lib/load";
import { InvoiceForm } from "@/components/invoice-form";
import { PageHeader } from "@/components/ui";
import { invoiceFormData } from "../../../form-data";

export const metadata = { title: "Edit recurring invoice" };

export default async function EditRecurringPage({ params }: PageProps<"/invoices/recurring/[id]/edit">) {
  const ctx = await ledgerContext();
  const { db, companyId } = ctx;
  const id = parseId((await params).id);
  const s = await orNotFound(getRecurring(db, companyId, id));
  const data = await invoiceFormData(ctx);
  const customers = data.customers.some((c) => c.id === s.customer.id)
    ? data.customers
    : [...data.customers, { id: s.customer.id, name: `${s.customer.name} (inactive)`, currency: s.customer.currency }];

  return (
    <>
      <PageHeader
        back={{ href: `/invoices/recurring/${id}`, label: s.name }}
        title="Edit recurring invoice"
        subtitle="Changes apply to invoices created from now on. Drafts and invoices already created stay as they are."
      />
      <InvoiceForm
        mode="recurring"
        {...data}
        customers={customers}
        invoiceId={id}
        defaultDate={todayIso()}
        recurring={{
          name: s.name,
          frequency: s.frequency,
          intervalCount: String(s.intervalCount),
          endDate: s.endDate ?? "",
          dueDays: String(s.dueDays),
          locked: s.runsCreated > 0,
        }}
        initial={{
          customerId: s.customer.id,
          issueDate: s.startDate,
          dueDate: "",
          reference: s.reference ?? "",
          notes: s.notes ?? "",
          locationId: s.location?.id ?? null,
          lines: s.lines.map((l) => ({
            itemId: l.itemId,
            description: l.description,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            taxRate: l.taxRate,
            taxCodeId: l.taxCodeId,
            revenueAccountId: l.revenueAccountId,
          })),
        }}
      />
    </>
  );
}
