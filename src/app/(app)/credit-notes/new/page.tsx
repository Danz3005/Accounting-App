import Link from "next/link";
import { writeContext } from "@/lib/context";
import { todayIso } from "@/lib/dates";
import { creditNoteFromInvoice } from "@/lib/invoicing";
import { orNotFound } from "@/lib/load";
import { InvoiceForm } from "@/components/invoice-form";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { invoiceFormData } from "../../invoices/form-data";

export const metadata = { title: "New credit note" };

export default async function NewCreditNotePage({ searchParams }: PageProps<"/credit-notes/new">) {
  const ctx = await writeContext();
  const { db, companyId } = ctx;
  const sp = await searchParams;
  const invoiceId = Number(sp.invoice);
  const data = await invoiceFormData(ctx);
  const today = todayIso();
  const from =
    Number.isSafeInteger(invoiceId) && invoiceId > 0 ? await orNotFound(creditNoteFromInvoice(db, companyId, invoiceId)) : null;
  const requested = Number(sp.customer);
  const customerId = from?.input.customerId ?? (data.customers.some((c) => c.id === requested) ? requested : null);
  // A credited invoice's customer stays selectable even if made inactive since.
  const customers =
    from && !data.customers.some((c) => c.id === from.input.customerId)
      ? [...data.customers, { id: from.input.customerId, name: "(inactive customer)", currency: from.invoice.currency }]
      : data.customers;

  return (
    <>
      <PageHeader
        back={from ? { href: `/invoices/${from.invoice.id}`, label: `Invoice ${from.invoice.label}` } : { href: "/credit-notes", label: "Credit notes" }}
        title={from ? `Credit note for ${from.invoice.label}` : "New credit note"}
        subtitle={
          from
            ? "The invoice's lines are copied: keep what you are crediting and change the quantities or prices."
            : "A credit note that credits no invoice becomes customer credit, to apply to invoices or refund."
        }
      />
      {customers.length === 0 ? (
        <Card>
          <EmptyState title="Add a customer first">
            <Link href="/customers/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
              Create a customer
            </Link>
          </EmptyState>
        </Card>
      ) : (
        <InvoiceForm
          mode="credit-note"
          {...data}
          customers={customers}
          defaultDate={from && today < from.invoice.issueDate ? from.invoice.issueDate : today}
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
              : null
          }
          initial={
            customerId
              ? {
                  customerId,
                  issueDate: from && today < from.invoice.issueDate ? from.invoice.issueDate : today,
                  dueDate: "",
                  reference: "",
                  notes: "",
                  locationId: from?.input.locationId ?? null,
                  lines: from?.input.lines ?? [],
                }
              : undefined
          }
        />
      )}
    </>
  );
}
