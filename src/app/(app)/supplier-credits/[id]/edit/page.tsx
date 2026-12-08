import { redirect } from "next/navigation";
import { ledgerContext } from "@/lib/context";
import { todayIso } from "@/lib/dates";
import { orNotFound, parseId } from "@/lib/load";
import { getSupplierCredit, supplierCreditFromBill } from "@/lib/purchasing";
import { BillForm } from "@/components/bill-form";
import { PageHeader } from "@/components/ui";
import { billFormData } from "../../../bills/form-data";

export const metadata = { title: "Edit supplier credit note" };

export default async function EditSupplierCreditPage({ params }: PageProps<"/supplier-credits/[id]/edit">) {
  const ctx = await ledgerContext();
  const { db, companyId } = ctx;
  const id = parseId((await params).id);
  const credit = await orNotFound(getSupplierCredit(db, companyId, id));
  if (credit.status !== "draft") redirect(`/supplier-credits/${id}`);
  const data = await billFormData(ctx);
  // The credited bill may have been voided since; then nothing more can be credited on it.
  const from = credit.bill ? await supplierCreditFromBill(db, companyId, credit.bill.id).catch(() => null) : null;
  const suppliers = data.suppliers.some((s) => s.id === credit.supplier.id)
    ? data.suppliers
    : [...data.suppliers, { id: credit.supplier.id, name: `${credit.supplier.name} (inactive)`, paymentTermsDays: 30, currency: credit.currency }];

  return (
    <>
      <PageHeader back={{ href: `/supplier-credits/${id}`, label: "Draft supplier credit note" }} title="Edit draft supplier credit note" />
      <BillForm
        mode="credit"
        {...data}
        suppliers={suppliers}
        billId={id}
        defaultDate={todayIso()}
        creditedBill={
          from
            ? { id: from.bill.id, label: from.bill.label, billDate: from.bill.billDate, room: from.room, exchangeRate: from.bill.exchangeRate }
            : credit.bill
              ? // Voided since: keep the link (nothing more can be credited on it).
                { id: credit.bill.id, label: credit.bill.label, billDate: "", room: "0.0000", exchangeRate: credit.exchangeRate }
              : null
        }
        initial={{
          supplierId: credit.supplier.id,
          billDate: credit.creditDate,
          dueDate: "",
          supplierReference: credit.supplierReference ?? "",
          notes: credit.notes ?? "",
          exchangeRate: credit.exchangeRate,
          lines: credit.lines.map((l) => ({
            description: l.description,
            accountId: l.accountId,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            taxRate: l.taxRate,
            taxCodeId: l.taxCodeId,
          })),
        }}
      />
    </>
  );
}
