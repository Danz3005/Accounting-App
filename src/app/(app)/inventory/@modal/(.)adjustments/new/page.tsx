import { RouteModal } from "@/components/route-modal";
import Page from "../../../adjustments/new/page";

export const metadata = { title: "New stock adjustment" };

/** Opened from the list: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function NewStockAdjustmentModal(props: PageProps<"/inventory/adjustments/new">) {
  return (
    <RouteModal title="New stock adjustment" size="lg">
      <Page {...props} />
    </RouteModal>
  );
}
