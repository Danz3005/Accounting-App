import { redirect } from "next/navigation";
import { ledgerContext } from "@/lib/context";
import { getInvoice } from "@/lib/invoicing";
import { orNotFound, parseId } from "@/lib/load";
import { todayIso } from "@/lib/dates";
import { InvoiceForm } from "@/components/invoice-form";
import { PageHeader } from "@/components/ui";
import { invoiceFormData } from "../../form-data";

export const metadata = { title: "Edit invoice" };

export default async function EditInvoicePage({ params }: PageProps<"/invoices/[id]/edit">) {
  const ctx = await ledgerContext();
  const { db, companyId } = ctx;
  const id = parseId((await params).id);
  const inv = await orNotFound(getInvoice(db, companyId, id));
  if (inv.status !== "draft") redirect(`/invoices/${id}`);
  const data = await invoiceFormData(ctx);
  // Keep the current customer selectable even if it was made inactive since.
  const customers = data.customers.some((c) => c.id === inv.customer.id)
    ? data.customers
    : [...data.customers, { id: inv.customer.id, name: `${inv.customer.name} (inactive)`, currency: inv.currency }];

  return (
    <>
      <PageHeader back={{ href: `/invoices/${id}`, label: "Draft invoice" }} title="Edit draft invoice" />
      <InvoiceForm
        {...data}
        customers={customers}
        invoiceId={id}
        defaultDate={todayIso()}
        initial={{
          customerId: inv.customer.id,
          issueDate: inv.issueDate,
          dueDate: inv.dueDate,
          reference: inv.reference ?? "",
          notes: inv.notes ?? "",
          locationId: inv.location?.id ?? null,
          exchangeRate: inv.exchangeRate,
          lines: inv.lines.map((l) => ({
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
