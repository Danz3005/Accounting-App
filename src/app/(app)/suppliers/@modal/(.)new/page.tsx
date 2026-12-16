import { RouteModal } from "@/components/route-modal";
import Page from "../../new/form-page";

export const metadata = { title: "New supplier" };

/** Opened from the list: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function NewSupplierModal(props: PageProps<"/suppliers/new">) {
  return (
    <RouteModal title="New supplier">
      <Page {...props} />
    </RouteModal>
  );
}
