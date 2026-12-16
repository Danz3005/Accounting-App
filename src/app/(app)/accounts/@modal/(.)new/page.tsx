import { RouteModal } from "@/components/route-modal";
import Page from "../../new/form-page";

export const metadata = { title: "New account" };

/** Opened from the chart of accounts: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function NewAccountModal() {
  return (
    <RouteModal title="New account">
      <Page />
    </RouteModal>
  );
}
