import Link from "next/link";
import { writeContext } from "@/lib/context";
import { getSupplier, openBills, parseSupplierCreditSource, supplierCreditSourceKey, supplierCreditSources } from "@/lib/purchasing";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso } from "@/lib/dates";
import { inCurrency, money, sum } from "@/lib/money";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { ApplySupplierCreditForm } from "./apply-credit-form";

export const metadata = { title: "Apply supplier credit" };

export default async function ApplySupplierCreditPage({ params, searchParams }: PageProps<"/suppliers/[id]/apply-credit">) {
  const { db, companyId } = await writeContext();
  const id = parseId((await params).id);
  const sp = await searchParams;
  const supplier = await orNotFound(getSupplier(db, companyId, id));
  const [credits, open] = await Promise.all([
    supplierCreditSources(db, companyId, { supplierId: id }),
    openBills(db, companyId, id),
  ]);
  const requested = parseSupplierCreditSource(typeof sp.source === "string" ? sp.source : null);
  const requestedKey = requested ? supplierCreditSourceKey(requested) : "";
  const initial = credits.find((c) => c.key === requestedKey) ?? credits[0];
  const total = sum(credits.map((c) => money(c.unused)));

  return (
    <>
      <PageHeader
        back={{ href: `/suppliers/${id}`, label: supplier.name }}
        title="Apply supplier credit"
        subtitle={`${supplier.name} · ${inCurrency(total, supplier.currency)} of unused credit`}
      />
      {credits.length === 0 ? (
        <Card>
          <EmptyState title="This supplier has no unused credit">
            Credit comes from supplier payments not fully applied to bills and from supplier credit notes.
          </EmptyState>
        </Card>
      ) : open.length === 0 ? (
        <Card>
          <EmptyState title="This supplier has no unpaid bills">
            The credit stays on file for the next bill, or when the supplier pays it back you can{" "}
            <Link href={`/supplier-refunds/new?source=${initial.key}`} className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
              record the refund
            </Link>
            .
          </EmptyState>
        </Card>
      ) : (
        <ApplySupplierCreditForm
          supplierId={id}
          credits={credits.map((c) => ({ key: c.key, label: c.label, date: c.date, dateLabel: formatDate(c.date), unused: c.unused }))}
          initialSource={initial.key}
          bills={open.map((b) => ({
            id: b.id,
            label: b.label,
            supplierReference: b.supplierReference,
            billDate: b.billDate,
            billLabel: formatDate(b.billDate),
            dueDate: formatDate(b.dueDate),
            balance: b.balance,
          }))}
          today={todayIso()}
          currency={supplier.currency}
        />
      )}
    </>
  );
}
