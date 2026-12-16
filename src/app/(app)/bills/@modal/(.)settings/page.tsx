import { RouteModal } from "@/components/route-modal";
import Page from "../../settings/page";

export const metadata = { title: "Bill settings" };

/** Opened from the list: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function BillSettingsModal() {
  return (
    <RouteModal title="Bill settings">
      <Page />
    </RouteModal>
  );
}
