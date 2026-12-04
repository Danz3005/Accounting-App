import { notFound, redirect } from "next/navigation";
import { ledgerContext } from "@/lib/context";
import { todayIso } from "@/lib/dates";
import { orNotFound, parseId } from "@/lib/load";
import { getBill } from "@/lib/purchasing";
import { BillForm } from "@/components/bill-form";
import { PageHeader } from "@/components/ui";
import { billFormData } from "../../form-data";

export const metadata = { title: "Edit bill" };

export default async function EditBillPage({ params }: PageProps<"/bills/[id]/edit">) {
  const { db, companyId } = await ledgerContext();
  const id = parseId((await params).id);
  const bill = await orNotFound(getBill(db, companyId, id));
  if (bill.status !== "draft") redirect(`/bills/${id}`);
  const data = await billFormData(db, companyId);
  // A draft may name a supplier that has since been made inactive: keep it selectable.
  if (!data.suppliers.some((s) => s.id === bill.supplierId)) {
    if (!bill.supplier) notFound();
    data.suppliers.push({ id: bill.supplier.id, name: bill.supplier.name, paymentTermsDays: 30 });
  }
  return (
    <>
      <PageHeader back={{ href: `/bills/${id}`, label: "Draft bill" }} title="Edit draft bill" />
      <BillForm
        {...data}
        billId={id}
        defaultDate={todayIso()}
        initial={{
          supplierId: bill.supplierId,
          billDate: bill.billDate,
          dueDate: bill.dueDate,
          supplierReference: bill.supplierReference ?? "",
          notes: bill.notes ?? "",
          lines: bill.lines.map((l) => ({
            description: l.description,
            accountId: l.accountId,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            taxRate: l.taxRate,
          })),
        }}
      />
    </>
  );
}
