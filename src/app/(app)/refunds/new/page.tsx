import { notFound } from "next/navigation";
import { ledgerContext } from "@/lib/context";
import { getCreditSource, getInvoiceSettings, parseCreditSource } from "@/lib/invoicing";
import { fxFormData } from "@/lib/currency/form-data";
import { listAccounts } from "@/lib/ledger";
import { orNotFound } from "@/lib/load";
import { todayIso } from "@/lib/dates";
import { inCurrency, money } from "@/lib/money";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { RefundForm } from "./refund-form";

export const metadata = { title: "Record refund" };

export default async function NewRefundPage({ searchParams }: PageProps<"/refunds/new">) {
  const ctx = await ledgerContext();
  const { db, companyId } = ctx;
  const sp = await searchParams;
  const parsed = parseCreditSource(typeof sp.source === "string" ? sp.source : null);
  // Refunds always pay back one payment's or credit note's credit.
  if (!parsed) notFound();
  const [source, accounts, settings, fx] = await Promise.all([
    orNotFound(getCreditSource(db, companyId, parsed)),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
    getInvoiceSettings(db, companyId),
    fxFormData(db, ctx),
  ]);
  const paidFrom = accounts.filter((a) => a.type === "asset" && !a.isControl && a.id !== settings.receivableAccountId);
  const defaultAccount = paidFrom.some((a) => a.id === settings.defaultDepositAccountId) ? settings.defaultDepositAccountId : null;
  const today = todayIso();
  const back =
    source.type === "payment"
      ? { href: `/payments/${source.id}`, label: `Payment ${source.label}` }
      : { href: `/credit-notes/${source.id}`, label: `Credit note ${source.label}` };

  return (
    <>
      <PageHeader
        back={back}
        title="Record refund"
        subtitle={`${source.customerName} · ${inCurrency(source.unused, source.currency)} unused on ${source.label}`}
      />
      {money(source.unused).lte(0) ? (
        <Card>
          <EmptyState title={`${source.label} has no unused credit`}>
            All of it was applied to invoices or refunded already.
          </EmptyState>
        </Card>
      ) : (
        <RefundForm
          source={{ key: source.key, label: source.label, date: source.date, unused: source.unused, currency: source.currency }}
          accounts={paidFrom.map(({ id, code, name, currency }) => ({ id, code, name, currency }))}
          defaultAccountId={defaultAccount}
          defaultDate={today < source.date ? source.date : today}
          fx={fx}
        />
      )}
    </>
  );
}
