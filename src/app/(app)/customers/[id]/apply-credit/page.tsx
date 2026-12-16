import Link from "next/link";
import { writeContext } from "@/lib/context";
import { customerCredits, getCustomer, openInvoices, parseCreditSource, creditSourceKey } from "@/lib/invoicing";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso } from "@/lib/dates";
import { inCurrency, money, sum } from "@/lib/money";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { ApplyCreditForm } from "./apply-credit-form";

export const metadata = { title: "Apply credit" };

export default async function ApplyCreditPage({ params, searchParams }: PageProps<"/customers/[id]/apply-credit">) {
  const { db, companyId } = await writeContext();
  const id = parseId((await params).id);
  const sp = await searchParams;
  const customer = await orNotFound(getCustomer(db, companyId, id));
  const [credits, open] = await Promise.all([
    customerCredits(db, companyId, { customerId: id }),
    openInvoices(db, companyId, id),
  ]);
  const requested = parseCreditSource(typeof sp.source === "string" ? sp.source : null);
  const requestedKey = requested ? creditSourceKey(requested) : "";
  const initial = credits.find((c) => c.key === requestedKey) ?? credits[0];
  const total = sum(credits.map((c) => money(c.unused)));

  return (
    <>
      <PageHeader
        back={{ href: `/customers/${id}`, label: customer.name }}
        title="Apply credit"
        subtitle={`${customer.name} · ${inCurrency(total, customer.currency)} of unused credit`}
      />
      {credits.length === 0 ? (
        <Card>
          <EmptyState title="This customer has no unused credit">
            Credit comes from payments not fully applied to invoices and from credit notes.
          </EmptyState>
        </Card>
      ) : open.length === 0 ? (
        <Card>
          <EmptyState title="This customer has no unpaid invoices">
            The credit stays on file for the next invoice, or you can{" "}
            <Link href={`/refunds/new?source=${initial.key}`} className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
              refund it
            </Link>
            .
          </EmptyState>
        </Card>
      ) : (
        <ApplyCreditForm
          customerId={id}
          credits={credits.map((c) => ({ key: c.key, label: c.label, date: c.date, dateLabel: formatDate(c.date), unused: c.unused }))}
          initialSource={initial.key}
          invoices={open.map((i) => ({
            id: i.id,
            label: i.label,
            issueDate: i.issueDate,
            issueLabel: formatDate(i.issueDate),
            dueDate: formatDate(i.dueDate),
            balance: i.balance,
          }))}
          today={todayIso()}
          currency={customer.currency}
        />
      )}
    </>
  );
}
