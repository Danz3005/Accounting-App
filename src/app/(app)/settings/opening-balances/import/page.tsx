import Link from "next/link";
import { writeContext } from "@/lib/context";
import { getOpeningAccount, suggestedOpeningDate } from "@/lib/opening";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { RecordImportForm } from "@/components/record-import-form";

export const metadata = { title: "Import opening balances" };

const SIDES = {
  customers: {
    kind: "opening-customers",
    title: "Import what customers owe",
    subtitle:
      "A CSV file with one row for each invoice that was still unpaid when you moved, for the amount still open. A negative amount is credit the customer had not used. Customers must be here already.",
  },
  suppliers: {
    kind: "opening-suppliers",
    title: "Import what you owe suppliers",
    subtitle:
      "A CSV file with one row for each bill that was still unpaid when you moved, for the amount still open. A negative amount is credit you had not used. Suppliers must be here already.",
  },
} as const;

export default async function ImportOpeningDocumentsPage({ searchParams }: PageProps<"/settings/opening-balances/import">) {
  const { db, companyId, multiCurrency, inventory } = await writeContext();
  const side = SIDES[(await searchParams).side === "suppliers" ? "suppliers" : "customers"];
  const [account, date] = await Promise.all([getOpeningAccount(db, companyId), suggestedOpeningDate(db, companyId)]);
  return (
    <>
      <PageHeader back={{ href: "/settings/opening-balances", label: "Opening balances" }} title={side.title} subtitle={side.subtitle} />
      {account ? (
        <RecordImportForm kind={side.kind} has={{ multiCurrency, inventory }} openingDate={date} />
      ) : (
        <Card>
          <EmptyState title="Choose the opening balance account first">
            <Link href="/settings/opening-balances" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
              Back to Opening balances
            </Link>
          </EmptyState>
        </Card>
      )}
    </>
  );
}
