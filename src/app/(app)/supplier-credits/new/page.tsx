import Link from "next/link";
import { writeContext } from "@/lib/context";
import { todayIso } from "@/lib/dates";
import { orNotFound } from "@/lib/load";
import { supplierCreditFromBill, supplierCreditFromReceipt, type SupplierCreditPrefill } from "@/lib/purchasing";
import { BillForm } from "@/components/bill-form";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { billFormData } from "../../bills/form-data";
import { returnFormData } from "../form-data";
import { INVENTORY_ENABLED } from "@/lib/inventory/enabled";

export const metadata = { title: "New supplier credit note" };

const positive = (v: unknown) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

export default async function NewSupplierCreditPage({ searchParams }: PageProps<"/supplier-credits/new">) {
  const ctx = await writeContext();
  const { db, companyId } = ctx;
  const sp = await searchParams;
  const billId = positive(sp.bill);
  const receiptId = positive(sp.receipt);
  const data = await billFormData(ctx);
  const today = todayIso();
  // Started from a bill, or from a stock receipt (goods going back): its bill if it has one.
  const from: SupplierCreditPrefill | null = billId
    ? await orNotFound(supplierCreditFromBill(db, companyId, billId))
    : receiptId
      ? await orNotFound(supplierCreditFromReceipt(db, companyId, receiptId))
      : null;
  const { stockItems, locations } = await returnFormData(ctx, from?.input.lines);
  const requested = Number(sp.supplier);
  const supplierId = from?.input.supplierId ?? (data.suppliers.some((s) => s.id === requested) ? requested : null);
  // A credited bill's supplier stays selectable even if made inactive since.
  const suppliers =
    from && !data.suppliers.some((s) => s.id === from.input.supplierId)
      ? [...data.suppliers, { id: from.input.supplierId, name: "(inactive supplier)", paymentTermsDays: 30, currency: from.bill?.currency ?? null }]
      : data.suppliers;
  const bill = from?.bill ?? null;
  const date = bill && today < bill.billDate ? bill.billDate : today;
  const returns = from?.receipt && stockItems.length > 0;

  return (
    <>
      <PageHeader
        back={
          bill
            ? { href: `/bills/${bill.id}`, label: `Bill ${bill.label}` }
            : from?.receipt && INVENTORY_ENABLED
              ? { href: `/inventory/receipts/${from.receipt.id}`, label: `Receipt ${from.receipt.label}` }
              : { href: "/supplier-credits", label: "Supplier credit notes" }
        }
        title={bill ? `Credit note for ${bill.label}` : from?.receipt ? `Return of ${from.receipt.label}` : "New supplier credit note"}
        subtitle={
          returns
            ? `The items of ${from.receipt!.label} are listed as returns: keep what goes back to the supplier and change the quantities. Posting takes them out of stock.`
            : bill
              ? bill.fromReceipt
                ? "Enter what the supplier credited."
                : "The bill's lines are copied: keep what the supplier credited and change the quantities or prices."
              : "A credit note that credits no bill becomes supplier credit, to apply to bills or get refunded."
        }
      />
      {suppliers.length === 0 ? (
        <Card>
          <EmptyState title="Add a supplier first">
            <Link href="/suppliers/new" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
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
          stockItems={stockItems}
          locations={locations}
          defaultDate={date}
          creditedBill={
            bill && from?.room ? { id: bill.id, label: bill.label, billDate: bill.billDate, room: from.room, exchangeRate: bill.exchangeRate } : null
          }
          initial={
            supplierId
              ? {
                  supplierId,
                  billDate: date,
                  dueDate: "",
                  supplierReference: "",
                  notes: "",
                  // An inactive location can't be chosen: the form asks for another.
                  locationId: locations.some((l) => l.id === from?.input.locationId) ? from?.input.locationId : undefined,
                  lines: from?.input.lines ?? [],
                }
              : undefined
          }
        />
      )}
    </>
  );
}
