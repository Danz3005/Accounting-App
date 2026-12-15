import { catalogWriteContext } from "@/lib/context";
import { ItemForm } from "@/components/item-form";
import { PageHeader } from "@/components/ui";
import { revenueAccountOptions } from "../form-data";
import { taxCodeOptions } from "../../settings/tax-codes/options";

export const metadata = { title: "New item" };

export default async function NewItemPage() {
  const { db, companyId, inventory } = await catalogWriteContext();
  const [revenueAccounts, taxCodes] = await Promise.all([revenueAccountOptions(db, companyId), taxCodeOptions(db, companyId)]);
  return (
    <>
      <PageHeader back={{ href: "/items", label: "Products & Services" }} title="New item" />
      <ItemForm revenueAccounts={revenueAccounts} taxCodes={taxCodes} inventory={inventory} />
    </>
  );
}
