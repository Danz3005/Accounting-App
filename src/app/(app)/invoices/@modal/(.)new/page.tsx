import { RouteModal } from "@/components/route-modal";
import { NewInvoiceContent } from "../../new/content";

export const metadata = { title: "New invoice" };

/** "New invoice" opened from the invoice list: the same form, in a pop-up over the list. */
export default async function NewInvoiceModal({ searchParams }: PageProps<"/invoices/new">) {
  const { customer } = await searchParams;
  return (
    <RouteModal title="New invoice" size="lg">
      <NewInvoiceContent customer={customer} />
    </RouteModal>
  );
}
