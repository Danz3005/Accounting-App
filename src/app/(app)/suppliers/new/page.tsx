import { inventoryContext } from "@/lib/context";
import { SupplierForm } from "@/components/supplier-form";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "New supplier" };

export default async function NewSupplierPage({ searchParams }: PageProps<"/suppliers/new">) {
  await inventoryContext();
  const fromReceipt = (await searchParams).returnTo === "receipt";
  return (
    <>
      <PageHeader
        back={fromReceipt ? { href: "/inventory/receipts/new", label: "New stock receipt" } : { href: "/suppliers", label: "Suppliers" }}
        title="New supplier"
      />
      <SupplierForm returnTo={fromReceipt ? "receipt" : undefined} />
    </>
  );
}
