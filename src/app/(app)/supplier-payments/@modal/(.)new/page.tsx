import { RouteModal } from "@/components/route-modal";
import Page from "../../new/form-page";

export const metadata = { title: "Pay supplier" };

/** Opened from the list: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function PaySupplierModal(props: PageProps<"/supplier-payments/new">) {
  return (
    <RouteModal title="Pay supplier" size="lg">
      <Page {...props} />
    </RouteModal>
  );
}
