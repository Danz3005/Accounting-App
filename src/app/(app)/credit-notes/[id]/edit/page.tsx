import { redirect } from "next/navigation";
import { ledgerContext } from "@/lib/context";
import { todayIso } from "@/lib/dates";
import { creditNoteFromInvoice, getCreditNote } from "@/lib/invoicing";
import { orNotFound, parseId } from "@/lib/load";
import { InvoiceForm } from "@/components/invoice-form";
import { PageHeader } from "@/components/ui";
import { invoiceFormData } from "../../../invoices/form-data";

export const metadata = { title: "Edit credit note" };

export default async function EditCreditNotePage({ params }: PageProps<"/credit-notes/[id]/edit">) {
  const ctx = await ledgerContext();
  const { db, companyId } = ctx;
  const id = parseId((await params).id);
  const cn = await orNotFound(getCreditNote(db, companyId, id));
  if (cn.status !== "draft") redirect(`/credit-notes/${id}`);
  const data = await invoiceFormData(ctx);
  // The credited invoice may have been voided since; then it can't be issued against.
  const from = cn.invoice ? await creditNoteFromInvoice(db, companyId, cn.invoice.id).catch(() => null) : null;
  const customers = data.customers.some((c) => c.id === cn.customer.id)
    ? data.customers
    : [...data.customers, { id: cn.customer.id, name: `${cn.customer.name} (inactive)`, currency: cn.currency }];

  return (
    <>
      <PageHeader back={{ href: `/credit-notes/${id}`, label: "Draft credit note" }} title="Edit draft credit note" />
      <InvoiceForm
        mode="credit-note"
        {...data}
        customers={customers}
        invoiceId={id}
        defaultDate={todayIso()}
        creditedInvoice={
          from
            ? {
                id: from.invoice.id,
                label: from.invoice.label,
                issueDate: from.invoice.issueDate,
                room: from.room,
                returnable: from.returnable,
                exchangeRate: from.invoice.exchangeRate,
              }
            : cn.invoice
              ? // Voided since: keep the link (nothing more can be credited on it).
                { id: cn.invoice.id, label: cn.invoice.label, issueDate: "", room: "0.0000", returnable: {}, exchangeRate: cn.exchangeRate }
              : null
        }
        initial={{
          customerId: cn.customer.id,
          issueDate: cn.issueDate,
          dueDate: "",
          reference: cn.reference ?? "",
          notes: cn.notes ?? "",
          locationId: cn.location?.id ?? null,
          exchangeRate: cn.exchangeRate,
          lines: cn.lines.map((l) => ({
            itemId: l.itemId,
            description: l.description,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            taxRate: l.taxRate,
            taxCodeId: l.taxCodeId,
            revenueAccountId: l.revenueAccountId,
            returnToStock: l.returnToStock,
          })),
        }}
      />
    </>
  );
}
