import Link from "next/link";
import { writeContext } from "@/lib/context";
import { listAssetClasses } from "@/lib/assets";
import { todayIso } from "@/lib/dates";
import { formatTaxRate } from "@/lib/tax/format";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { AssetForm } from "../asset-forms";

export const metadata = { title: "New asset" };

export default async function NewAssetPage() {
  const { db, companyId, company } = await writeContext();
  const classes = await listAssetClasses(db, companyId, { activeOnly: true });
  return (
    <>
      <PageHeader back={{ href: "/assets", label: "Fixed assets" }} title="New asset" />
      {classes.length === 0 ? (
        <Card>
          <EmptyState title="Add an asset class first">
            <Link href="/assets/classes" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
              Asset classes
            </Link>{" "}
            set the yearly rate and the accounts depreciation posts to.
          </EmptyState>
        </Card>
      ) : (
        <>
          <p className="mb-4 max-w-2xl text-sm text-neutral-500">
            Adding an asset posts nothing. Record the purchase itself as a bill or a journal entry on the class&apos;s asset
            account, so the register and the ledger agree.
          </p>
          <AssetForm
            classes={classes.map((c) => ({ id: c.id, name: c.name, rate: formatTaxRate(c.rate).slice(0, -1) }))}
            initial={{ acquiredDate: todayIso() }}
            currency={company.baseCurrency}
          />
        </>
      )}
    </>
  );
}
