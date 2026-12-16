import { RouteModal } from "@/components/route-modal";
import Page from "../../new/form-page";

export const metadata = { title: "New customer" };

/** Opened from the list: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function NewCustomerModal(props: PageProps<"/customers/new">) {
  return (
    <RouteModal title="New customer">
      <Page {...props} />
    </RouteModal>
  );
}
