import { RouteModal } from "@/components/route-modal";
import Page from "../../new/form-page";

export const metadata = { title: "New supplier credit note" };

/** Opened from the list: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function NewSupplierCreditModal(props: PageProps<"/supplier-credits/new">) {
  return (
    <RouteModal title="New supplier credit note" size="lg">
      <Page {...props} />
    </RouteModal>
  );
}
