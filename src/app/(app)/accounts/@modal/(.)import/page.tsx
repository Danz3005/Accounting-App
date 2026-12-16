import { RouteModal } from "@/components/route-modal";
import { importAccountsView } from "../../import/content";

export const metadata = { title: "Import chart of accounts" };

/** Import opened from the chart of accounts: the same form, in a pop-up over the list. */
export default async function ImportAccountsModal() {
  const { subtitle, form } = await importAccountsView();
  return (
    <RouteModal title="Import chart of accounts" description={subtitle} size="lg">
      {form}
    </RouteModal>
  );
}
