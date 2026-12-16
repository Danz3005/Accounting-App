import Link from "next/link";
import { writeContext } from "@/lib/context";
import { fxFormData } from "@/lib/currency/form-data";
import { isIsoDate } from "@/lib/dates";
import { listCustomers } from "@/lib/invoicing";
import { getOpeningAccount, OPENING_KINDS, suggestedOpeningDate, type OpeningKind } from "@/lib/opening";
import { listSuppliers } from "@/lib/purchasing";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { OpeningDocumentForm } from "./document-form";

export const metadata = { title: "Opening balance" };

const TITLES: Record<OpeningKind, { title: string; subtitle: string }> = {
  invoice: {
    title: "Unpaid invoice from your old system",
    subtitle: "The amount a customer still owed on one invoice when you moved. It becomes an invoice here, without tax.",
  },
  "credit-note": {
    title: "Customer credit from your old system",
    subtitle: "Money a customer had paid in advance, or a credit note not yet used. It can be applied to invoices or refunded.",
  },
  bill: {
    title: "Unpaid bill from your old system",
    subtitle: "The amount you still owed a supplier on one bill when you moved. It becomes a bill here, without tax.",
  },
  "supplier-credit": {
    title: "Supplier credit from your old system",
    subtitle: "Money you had paid a supplier in advance, or a credit note not yet used. It can be applied to bills or refunded.",
  },
};

export default async function NewOpeningDocumentPage({ searchParams }: PageProps<"/settings/opening-balances/new">) {
  const ctx = await writeContext();
  const { db, companyId } = ctx;
  const sp = await searchParams;
  const kind: OpeningKind = OPENING_KINDS.find((k) => k === sp.kind) ?? "invoice";
  const customerSide = kind === "invoice" || kind === "credit-note";
  const added = Math.max(0, Math.floor(Number(sp.added)) || 0);
  const [account, parties, date, fx] = await Promise.all([
    getOpeningAccount(db, companyId),
    customerSide ? listCustomers(db, companyId) : listSuppliers(db, companyId),
    suggestedOpeningDate(db, companyId),
    fxFormData(db, ctx),
  ]);

  return (
    <>
      <PageHeader back={{ href: "/settings/opening-balances", label: "Opening balances" }} {...TITLES[kind]} />
      {!account ? (
        <Card>
          <EmptyState title="Choose the opening balance account first">
            <Link href="/settings/opening-balances" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
              Back to Opening balances
            </Link>
          </EmptyState>
        </Card>
      ) : parties.length === 0 ? (
        <Card>
          <EmptyState title={customerSide ? "Add the customer first" : "Add the supplier first"}>
            <Link href={customerSide ? "/customers/new" : "/suppliers/new"} className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
              {customerSide ? "New customer" : "New supplier"}
            </Link>
          </EmptyState>
        </Card>
      ) : (
        <OpeningDocumentForm
          key={`${kind}-${added}`}
          kind={kind}
          defaultPartyId={Number(sp.party) || null}
          added={added}
          parties={parties.map((p) => ({ id: p.id, name: p.name, currency: p.currency }))}
          defaultDate={typeof sp.date === "string" && isIsoDate(sp.date) ? sp.date : date}
          fx={fx}
        />
      )}
    </>
  );
}
