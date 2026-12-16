import { RouteModal } from "@/components/route-modal";
import Page from "../../new/form-page";

export const metadata = { title: "New bill" };

/** Opened from the list: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function NewBillModal(props: PageProps<"/bills/new">) {
  return (
    <RouteModal title="New bill" size="lg">
      <Page {...props} />
    </RouteModal>
  );
}
