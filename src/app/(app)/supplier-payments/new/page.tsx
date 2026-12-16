import { RouteModal } from "@/components/route-modal";
import ListPage from "../page";
import FormPage from "./form-page";

export const metadata = { title: "Pay supplier" };

/**
 * Pay supplier has no page of its own: its address (a link, the + New menu, a reload) shows the list with the
 * form in a pop-up over it, the same pop-up the list opens (@modal). Closing it leaves the list.
 */
export default async function PaySupplierRoute(props: PageProps<"/supplier-payments/new">) {
  return (
    <>
      <ListPage params={Promise.resolve({})} searchParams={Promise.resolve({})} />
      <RouteModal title="Pay supplier" size="lg" closeTo="/supplier-payments">
        <FormPage {...props} />
      </RouteModal>
    </>
  );
}
