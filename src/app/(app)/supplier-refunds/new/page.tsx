import { notFound } from "next/navigation";
import { ledgerContext } from "@/lib/context";
import { getInvoiceSettings } from "@/lib/invoicing";
import { getPurchaseSettings, getSupplierCreditSource, parseSupplierCreditSource } from "@/lib/purchasing";
import { fxFormData } from "@/lib/currency/form-data";
import { listAccounts } from "@/lib/ledger";
import { orNotFound } from "@/lib/load";
import { todayIso } from "@/lib/dates";
import { inCurrency, money } from "@/lib/money";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { SupplierRefundForm } from "./refund-form";

export const metadata = { title: "Record supplier refund" };

export default async function NewSupplierRefundPage({ searchParams }: PageProps<"/supplier-refunds/new">) {
  const ctx = await ledgerContext();
  const { db, companyId } = ctx;
  const sp = await searchParams;
  const parsed = parseSupplierCreditSource(typeof sp.source === "string" ? sp.source : null);
  // A refund always pays back one supplier payment's or credit note's credit.
  if (!parsed) notFound();
  const [source, accounts, settings, purchase, fx] = await Promise.all([
    orNotFound(getSupplierCreditSource(db, companyId, parsed)),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
    getInvoiceSettings(db, companyId),
    getPurchaseSettings(db, companyId),
    fxFormData(db, ctx),
  ]);
  const paidInto = accounts.filter((a) => a.type === "asset" && !a.isControl && a.id !== settings.receivableAccountId);
  // The account suppliers are usually paid from is where their refunds usually arrive.
  const defaultAccount = paidInto.some((a) => a.id === purchase.defaultPaymentAccountId) ? purchase.defaultPaymentAccountId : null;
  const today = todayIso();
  const back =
    source.type === "payment"
      ? { href: `/supplier-payments/${source.id}`, label: `Supplier payment ${source.label}` }
      : { href: `/supplier-credits/${source.id}`, label: `Supplier credit note ${source.label}` };

  return (
    <>
      <PageHeader
        back={back}
        title="Record supplier refund"
        subtitle={`${source.supplierName} · ${inCurrency(source.unused, source.currency)} unused on ${source.label}`}
      />
      {money(source.unused).lte(0) ? (
        <Card>
          <EmptyState title={`${source.label} has no unused credit`}>
            All of it was applied to bills or refunded already.
          </EmptyState>
        </Card>
      ) : (
        <SupplierRefundForm
          source={{ key: source.key, label: source.label, date: source.date, unused: source.unused, currency: source.currency }}
          accounts={paidInto.map(({ id, code, name, currency }) => ({ id, code, name, currency }))}
          defaultAccountId={defaultAccount}
          defaultDate={today < source.date ? source.date : today}
          fx={fx}
        />
      )}
    </>
  );
}
