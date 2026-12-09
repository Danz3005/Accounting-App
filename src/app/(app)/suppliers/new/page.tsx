import { writeContext } from "@/lib/context";
import { SupplierForm } from "@/components/supplier-form";
import { PageHeader } from "@/components/ui";
import { INVENTORY_ENABLED } from "@/lib/inventory/enabled";

export const metadata = { title: "New supplier" };

export default async function NewSupplierPage({ searchParams }: PageProps<"/suppliers/new">) {
  const { company, foreignCurrencies } = await writeContext();
  const from = (await searchParams).returnTo;
  // Stock receipts are part of inventory, which is switched off for now (src/lib/inventory/enabled.ts).
  const returnTo = (from === "receipt" && INVENTORY_ENABLED) || from === "bill" ? from : undefined;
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
