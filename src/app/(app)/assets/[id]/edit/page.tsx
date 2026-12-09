import { writeContext } from "@/lib/context";
import { getAsset, listAssetClasses } from "@/lib/assets";
import { orNotFound, parseId } from "@/lib/load";
import { csvMoney } from "@/lib/csv";
import { money } from "@/lib/money";
import { formatTaxRate } from "@/lib/tax/format";
import { PageHeader } from "@/components/ui";
import { AssetForm } from "../../asset-forms";

export const metadata = { title: "Edit asset" };

export default async function EditAssetPage({ params }: PageProps<"/assets/[id]/edit">) {
  const { db, companyId, company } = await writeContext();
  const id = parseId((await params).id);
  const [asset, classes] = await Promise.all([orNotFound(getAsset(db, companyId, id)), listAssetClasses(db, companyId)]);
  // An inactive class stays in the list for the asset that is already in it.
  const offered = classes.filter((c) => c.isActive || c.id === asset.classId);
  return (
    <>
      <PageHeader back={{ href: `/assets/${asset.id}`, label: asset.name }} title="Edit asset" />
      <AssetForm
        assetId={asset.id}
        classes={offered.map((c) => ({ id: c.id, name: c.name, rate: formatTaxRate(c.rate).slice(0, -1) }))}
        termsLocked={asset.termsLocked}
        currency={company.baseCurrency}
        initial={{
          classId: String(asset.classId),
          name: asset.name,
          reference: asset.reference ?? "",
          acquiredDate: asset.acquiredDate,
          cost: csvMoney(asset.cost),
          depreciationStartDate: asset.depreciationStartDate === asset.acquiredDate ? "" : asset.depreciationStartDate,
          openingAccumulated: money(asset.openingAccumulated).isZero() ? "" : csvMoney(asset.openingAccumulated),
          notes: asset.notes ?? "",
        }}
      />
    </>
  );
}
