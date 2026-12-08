import { redirect } from "next/navigation";
import { inventoryWriteContext } from "@/lib/context";
import { getReceipt } from "@/lib/inventory";
import { orNotFound, parseId } from "@/lib/load";
import { todayIso } from "@/lib/dates";
import { ReceiptForm } from "@/components/receipt-form";
import { PageHeader } from "@/components/ui";
import { receiptFormData } from "../../../form-data";

export const metadata = { title: "Edit receipt" };

export default async function EditReceiptPage({ params }: PageProps<"/inventory/receipts/[id]/edit">) {
  const ctx = await inventoryWriteContext();
  const { db, companyId } = ctx;
  const id = parseId((await params).id);
  const receipt = await orNotFound(getReceipt(db, companyId, id));
  if (receipt.status !== "draft") redirect(`/inventory/receipts/${id}`);
  const data = await receiptFormData(ctx);
  // Keep the receipt's own supplier selectable even if it was deactivated since.
  const suppliers = data.suppliers.some((s) => s.id === receipt.supplierId)
    ? data.suppliers
    : [...data.suppliers, { id: receipt.supplierId, name: receipt.supplierName, currency: receipt.currency }];

  return (
    <>
      <PageHeader back={{ href: `/inventory/receipts/${id}`, label: "Draft receipt" }} title="Edit draft receipt" />
      <ReceiptForm
        {...data}
        suppliers={suppliers}
        receiptId={id}
        defaultDate={todayIso()}
        initial={{
          supplierId: receipt.supplierId,
          locationId: receipt.locationId,
          receiptDate: receipt.receiptDate,
          reference: receipt.reference ?? "",
          notes: receipt.notes ?? "",
          creditAccountId: receipt.creditAccountId,
          exchangeRate: receipt.exchangeRate,
          lines: receipt.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity, unitCost: l.unitCost })),
        }}
      />
    </>
  );
}
