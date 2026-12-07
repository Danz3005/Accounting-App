import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { customerCreditTotal, getInvoiceSettings, listCustomers, openInvoices } from "@/lib/invoicing";
import { listAccounts } from "@/lib/ledger";
import { formatDate, todayIso } from "@/lib/dates";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { PaymentForm } from "../payment-form";

export const metadata = { title: "Record payment" };

export default async function NewPaymentPage({ searchParams }: PageProps<"/payments/new">) {
  const { db, companyId } = await ledgerContext();
  const sp = await searchParams;
  const [customers, accounts, settings] = await Promise.all([
    listCustomers(db, companyId),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
    getInvoiceSettings(db, companyId),
  ]);
  const requested = Number(sp.customer);
  const customer = customers.find((c) => c.id === requested) ?? null;
  const [open, existingCredit] = customer
    ? await Promise.all([openInvoices(db, companyId, customer.id), customerCreditTotal(db, companyId, customer.id)])
    : [[], "0"];
  const depositAccounts = accounts.filter(
    (a) => a.type === "asset" && !a.isControl && a.id !== settings.receivableAccountId,
  );
  const defaultDeposit = depositAccounts.some((a) => a.id === settings.defaultDepositAccountId)
    ? settings.defaultDepositAccountId
    : null;

  return (
    <>
      <PageHeader
        back={{ href: "/payments", label: "Payments" }}
        title="Record payment"
        subtitle="Money received from a customer. Apply it to their invoices; anything left over is kept as credit."
      />
      {customers.length === 0 ? (
        <Card>
          <EmptyState title="No customers yet">
            <Link href="/customers/new" className="font-medium text-slate-900 underline">
              Add a customer
            </Link>
          </EmptyState>
        </Card>
      ) : (
        <PaymentForm
          key={customer?.id ?? "none"}
          customers={customers.map(({ id, name, isActive }) => ({ id, name: isActive ? name : `${name} (inactive)` }))}
          customerId={customer?.id ?? null}
          invoices={open.map((i) => ({
            id: i.id,
            label: i.label,
            issueDate: i.issueDate,
            dueDate: formatDate(i.dueDate),
            total: i.total,
            balance: i.balance,
          }))}
          depositAccounts={depositAccounts.map(({ id, code, name }) => ({ id, code, name }))}
          defaultDepositAccountId={defaultDeposit}
          preselectInvoiceId={Number(sp.invoice) || null}
          defaultDate={todayIso()}
          existingCredit={existingCredit}
        />
      )}
    </>
  );
}
