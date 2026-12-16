import { writeContext } from "@/lib/context";
import { SupplierForm } from "@/components/supplier-form";
import { PageHeader } from "@/components/ui";
import { INVENTORY_ENABLED } from "@/lib/inventory/enabled";

export const metadata = { title: "New supplier" };

const BACK = {
  bill: { href: "/bills/new", label: "New bill" },
  receipt: { href: "/inventory/receipts/new", label: "New stock receipt" },
} as const;

/**
 * New supplier: a pop-up over the supplier list when opened from it, otherwise this page.
 * returnTo=bill|receipt (the "+ New supplier" links on those forms) sends the saved supplier straight back.
 */
export default async function NewSupplierPage({ searchParams }: PageProps<"/suppliers/new">) {
  const { company, foreignCurrencies } = await writeContext();
  const from = (await searchParams).returnTo;
  // Stock receipts are part of inventory, which is switched off for now (src/lib/inventory/enabled.ts).
  const returnTo = (from === "receipt" && INVENTORY_ENABLED) || from === "bill" ? from : undefined;
  const back = returnTo ? BACK[returnTo] : undefined;
  return (
    <>
      <PageHeader
        back={back ?? { href: "/suppliers", label: "Suppliers" }}
        title="New supplier"
        subtitle={back ? `Saving takes you back to your ${back.label.toLowerCase()}.` : undefined}
      />
      <div className="max-w-4xl">
        <SupplierForm
          returnTo={returnTo}
          cancelHref={back?.href ?? "/suppliers"}
          currencies={{ base: company.baseCurrency, foreign: foreignCurrencies }}
        />
      </div>
    </>
  );
}
