import { RouteModal } from "@/components/route-modal";
import ListPage from "../page";
import FormPage from "./form-page";

export const metadata = { title: "New supplier credit note" };

/**
 * New supplier credit note has no page of its own: its address (a link, the + New menu, a reload) shows the list with the
 * form in a pop-up over it, the same pop-up the list opens (@modal). Closing it leaves the list.
 */
export default async function NewSupplierCreditNoteRoute(props: PageProps<"/supplier-credits/new">) {
  return (
    <>
      <ListPage params={Promise.resolve({})} searchParams={Promise.resolve({})} />
      <RouteModal title="New supplier credit note" size="lg" closeTo="/supplier-credits">
        <FormPage {...props} />
      </RouteModal>
    </>
  );
}
