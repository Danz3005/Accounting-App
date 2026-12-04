import { ledgerContext } from "@/lib/context";
import { ItemForm } from "@/components/item-form";
import { PageHeader } from "@/components/ui";
import { revenueAccountOptions } from "../form-data";

export const metadata = { title: "New item" };

export default async function NewItemPage() {
  const { db, companyId, inventory } = await ledgerContext();
  return (
    <>
      <PageHeader back={{ href: "/items", label: "Products & Services" }} title="New item" />
      <ItemForm revenueAccounts={await revenueAccountOptions(db, companyId)} inventory={inventory} />
    </>
  );
}
