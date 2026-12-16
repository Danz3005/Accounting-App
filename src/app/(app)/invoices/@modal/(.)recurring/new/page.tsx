import { RouteModal } from "@/components/route-modal";
import Page from "../../../recurring/new/form-page";

export const metadata = { title: "New recurring invoice" };

/** Opened from the list: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function NewRecurringInvoiceModal(props: PageProps<"/invoices/recurring/new">) {
  return (
    <RouteModal title="New recurring invoice" size="lg">
      <Page {...props} />
    </RouteModal>
  );
}
