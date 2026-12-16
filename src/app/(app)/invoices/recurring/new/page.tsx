import { RouteModal } from "@/components/route-modal";
import ListPage from "../page";
import FormPage from "./form-page";

export const metadata = { title: "New recurring invoice" };

/**
 * New recurring invoice has no page of its own: its address (a link, the + New menu, a reload) shows the list with the
 * form in a pop-up over it, the same pop-up the list opens (@modal). Closing it leaves the list.
 */
export default async function NewRecurringInvoiceRoute(props: PageProps<"/invoices/recurring/new">) {
  return (
    <>
      <ListPage params={Promise.resolve({})} searchParams={Promise.resolve({})} />
      <RouteModal title="New recurring invoice" size="lg" closeTo="/invoices/recurring">
        <FormPage {...props} />
      </RouteModal>
    </>
  );
}
