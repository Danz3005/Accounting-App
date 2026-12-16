import { RouteModal } from "@/components/route-modal";
import ListPage from "../page";
import { NewInvoiceContent } from "./content";

export const metadata = { title: "New invoice" };

/**
 * New invoice has no page of its own: its address (a link, the + New menu, a reload) shows the list with the
 * form in a pop-up over it, the same pop-up the list opens (@modal). Closing it leaves the list.
 */
export default async function NewInvoiceRoute({ searchParams }: PageProps<"/invoices/new">) {
  const { customer } = await searchParams;
  return (
    <>
      <ListPage params={Promise.resolve({})} searchParams={Promise.resolve({})} />
      <RouteModal title="New invoice" size="lg" closeTo="/invoices">
        <NewInvoiceContent customer={customer} />
      </RouteModal>
    </>
  );
}
