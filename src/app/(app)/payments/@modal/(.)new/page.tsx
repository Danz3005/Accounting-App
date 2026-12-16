import { RouteModal } from "@/components/route-modal";
import Page from "../../new/form-page";

export const metadata = { title: "Record payment" };

/** Opened from the list: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function RecordPaymentModal(props: PageProps<"/payments/new">) {
  return (
    <RouteModal title="Record payment" size="lg">
      <Page {...props} />
    </RouteModal>
  );
}
