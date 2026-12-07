import { ledgerContext } from "@/lib/context";
import { CustomerForm } from "@/components/customer-form";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "New customer" };

export default async function NewCustomerPage({ searchParams }: PageProps<"/customers/new">) {
  const { company, foreignCurrencies } = await ledgerContext();
  const fromInvoice = (await searchParams).returnTo === "invoice";
  return (
    <>
      <PageHeader
        back={fromInvoice ? { href: "/invoices/new", label: "New invoice" } : { href: "/customers", label: "Customers" }}
        title="New customer"
      />
      <CustomerForm
        returnTo={fromInvoice ? "invoice" : undefined}
        currencies={{ base: company.baseCurrency, foreign: foreignCurrencies }}
      />
    </>
  );
}
