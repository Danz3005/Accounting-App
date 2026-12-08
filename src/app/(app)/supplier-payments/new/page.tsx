import Link from "next/link";
import { writeContext } from "@/lib/context";
import { formatDate, todayIso } from "@/lib/dates";
import { getInvoiceSettings } from "@/lib/invoicing";
import { bankPrefill } from "@/lib/banking";
import { BANKING_ENABLED } from "@/lib/banking/enabled";
import { fxFormData } from "@/lib/currency/form-data";
import { listAccounts } from "@/lib/ledger";
import { getPurchaseSettings, listSuppliers, openBills, supplierCreditTotal } from "@/lib/purchasing";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { SupplierPaymentForm } from "../supplier-payment-form";

export const metadata = { title: "Pay supplier" };

export default async function NewSupplierPaymentPage({ searchParams }: PageProps<"/supplier-payments/new">) {
  const ctx = await writeContext();
  const { db, companyId } = ctx;
  const sp = await searchParams;
  const [suppliers, accounts, settings, invoice, fromBank, fx] = await Promise.all([
    listSuppliers(db, companyId),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
    getPurchaseSettings(db, companyId),
    getInvoiceSettings(db, companyId),
    BANKING_ENABLED ? bankPrefill(db, companyId, sp.statementLine, "out") : Promise.resolve(null),
    fxFormData(db, ctx),
  ]);
  const requested = Number(sp.supplier);
  const supplier = suppliers.find((s) => s.id === requested) ?? null;
  const [open, existingCredit] = supplier
    ? await Promise.all([openBills(db, companyId, supplier.id), supplierCreditTotal(db, companyId, supplier.id)])
    : [[], "0"];
  const paidFrom = accounts.filter((a) => a.type === "asset" && !a.isControl && a.id !== invoice.receivableAccountId);
  // Opened from a bank statement row: the money left that bank account.
  const preferred = fromBank?.accountId ?? settings.defaultPaymentAccountId;
  const defaultPaidFrom = paidFrom.some((a) => a.id === preferred) ? preferred : null;

  return (
    <>
      <PageHeader
        back={
          fromBank
            ? { href: `/banking/${fromBank.bankAccountId}`, label: "Bank statement" }
            : { href: "/supplier-payments", label: "Supplier payments" }
        }
        title="Pay supplier"
        subtitle="Money paid to a supplier. Apply it to their bills; anything left over is kept as supplier credit."
      />
      {suppliers.length === 0 ? (
        <Card>
          <EmptyState title="No suppliers yet">
            <Link href="/suppliers/new" className="font-medium text-slate-900 underline">
              Add a supplier
            </Link>
          </EmptyState>
        </Card>
      ) : (
        <SupplierPaymentForm
          key={supplier?.id ?? "none"}
          suppliers={suppliers.map(({ id, name, isActive }) => ({ id, name: isActive ? name : `${name} (inactive)` }))}
          supplierId={supplier?.id ?? null}
          bills={open.map((b) => ({
            id: b.id,
            label: b.label,
            supplierReference: b.supplierReference,
            billDate: b.billDate,
            dueDate: formatDate(b.dueDate),
            total: b.total,
            balance: b.balance,
          }))}
          paidFromAccounts={paidFrom.map(({ id, code, name, currency }) => ({ id, code, name, currency }))}
          defaultPaidFromAccountId={defaultPaidFrom}
          preselectBillId={Number(sp.bill) || null}
          existingCredit={existingCredit}
          defaultDate={fromBank?.date ?? todayIso()}
          fromBank={fromBank}
          currency={supplier?.currency ?? null}
          fx={fx}
        />
      )}
    </>
  );
}
