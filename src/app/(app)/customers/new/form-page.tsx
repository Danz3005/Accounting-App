import { writeContext } from "@/lib/context";
import { CustomerForm } from "@/components/customer-form";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "New customer" };

/**
 * New customer: a pop-up over the customer list when opened from it, otherwise this page.
 * returnTo=invoice (the invoice form's "+ New customer") sends the saved customer straight back.
 */
export default async function NewCustomerPage({ searchParams }: PageProps<"/customers/new">) {
  const { company, foreignCurrencies } = await writeContext();
  const fromInvoice = (await searchParams).returnTo === "invoice";
  return (
    <>
      <PageHeader
        back={fromInvoice ? { href: "/invoices/new", label: "New invoice" } : { href: "/customers", label: "Customers" }}
        title="New customer"
        subtitle={fromInvoice ? "Saving takes you back to your new invoice." : undefined}
      />
      <div className="max-w-4xl">
        <CustomerForm
          returnTo={fromInvoice ? "invoice" : undefined}
          cancelHref={fromInvoice ? "/invoices/new" : "/customers"}
          currencies={{ base: company.baseCurrency, foreign: foreignCurrencies }}
        />
      </div>
    </>
  );
}
