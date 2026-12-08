import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { todayIso } from "@/lib/dates";
import { orNotFound } from "@/lib/load";
import { supplierCreditFromBill } from "@/lib/purchasing";
import { BillForm } from "@/components/bill-form";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { billFormData } from "../../bills/form-data";

export const metadata = { title: "New supplier credit note" };

export default async function NewSupplierCreditPage({ searchParams }: PageProps<"/supplier-credits/new">) {
  const ctx = await ledgerContext();
  const { db, companyId } = ctx;
  const sp = await searchParams;
  const billId = Number(sp.bill);
  const data = await billFormData(ctx);
  const today = todayIso();
  const from =
    Number.isSafeInteger(billId) && billId > 0 ? await orNotFound(supplierCreditFromBill(db, companyId, billId)) : null;
  const requested = Number(sp.supplier);
  const supplierId = from?.input.supplierId ?? (data.suppliers.some((s) => s.id === requested) ? requested : null);
  // A credited bill's supplier stays selectable even if made inactive since.
  const suppliers =
    from && !data.suppliers.some((s) => s.id === from.input.supplierId)
      ? [...data.suppliers, { id: from.input.supplierId, name: "(inactive supplier)", paymentTermsDays: 30, currency: from.bill.currency }]
      : data.suppliers;
  const date = from && today < from.bill.billDate ? from.bill.billDate : today;

  return (
    <>
      <PageHeader
        back={from ? { href: `/bills/${from.bill.id}`, label: `Bill ${from.bill.label}` } : { href: "/supplier-credits", label: "Supplier credit notes" }}
        title={from ? `Credit note for ${from.bill.label}` : "New supplier credit note"}
        subtitle={
          from
            ? from.bill.fromReceipt
              ? "Enter what the supplier credited. Stock is not changed: use a stock adjustment for goods sent back."
              : "The bill's lines are copied: keep what the supplier credited and change the quantities or prices."
            : "A credit note that credits no bill becomes supplier credit, to apply to bills or get refunded."
        }
      />
      {suppliers.length === 0 ? (
        <Card>
          <EmptyState title="Add a supplier first">
            <Link href="/suppliers/new" className="font-medium text-slate-900 underline">
              Create a supplier
            </Link>
          </EmptyState>
        </Card>
      ) : (
        <BillForm
          mode="credit"
          key={supplierId ?? "none"}
          {...data}
          suppliers={suppliers}
          defaultDate={date}
          creditedBill={
            from
              ? { id: from.bill.id, label: from.bill.label, billDate: from.bill.billDate, room: from.room, exchangeRate: from.bill.exchangeRate }
              : null
          }
          initial={
            supplierId
              ? { supplierId, billDate: date, dueDate: "", supplierReference: "", notes: "", lines: from?.input.lines ?? [] }
              : undefined
          }
        />
      )}
    </>
  );
}
