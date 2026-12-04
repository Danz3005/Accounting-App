import { inventoryContext } from "@/lib/context";
import { getSupplier } from "@/lib/inventory";
import { orNotFound, parseId } from "@/lib/load";
import { SupplierForm } from "@/components/supplier-form";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Supplier" };

export default async function SupplierPage({ params }: PageProps<"/suppliers/[id]">) {
  const { db, companyId } = await inventoryContext();
  const s = await orNotFound(getSupplier(db, companyId, parseId((await params).id)));
  return (
    <>
      <PageHeader back={{ href: "/suppliers", label: "Suppliers" }} title={s.name} />
      <SupplierForm
        supplierId={s.id}
        initial={{
          name: s.name,
          email: s.email ?? "",
          phone: s.phone ?? "",
          address: s.address ?? "",
          taxId: s.taxId ?? "",
          isActive: s.isActive,
        }}
      />
    </>
  );
}
