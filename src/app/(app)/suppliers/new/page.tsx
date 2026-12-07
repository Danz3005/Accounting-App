import { ledgerContext } from "@/lib/context";
import { SupplierForm } from "@/components/supplier-form";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "New supplier" };

export default async function NewSupplierPage({ searchParams }: PageProps<"/suppliers/new">) {
  const { company, foreignCurrencies } = await ledgerContext();
  const from = (await searchParams).returnTo;
  const returnTo = from === "receipt" || from === "bill" ? from : undefined;
  const back =
    returnTo === "receipt"
      ? { href: "/inventory/receipts/new", label: "New stock receipt" }
      : returnTo === "bill"
        ? { href: "/bills/new", label: "New bill" }
        : { href: "/suppliers", label: "Suppliers" };
  return (
    <>
      <PageHeader back={back} title="New supplier" />
      <SupplierForm returnTo={returnTo} currencies={{ base: company.baseCurrency, foreign: foreignCurrencies }} />
    </>
  );
}
