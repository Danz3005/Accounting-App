import Link from "next/link";
import { can } from "@/lib/auth/permissions";
import { ledgerContext } from "@/lib/context";
import { getInvoiceSettings } from "@/lib/invoicing";
import { formatTaxRate, listTaxCodes } from "@/lib/tax";
import { Badge, btn, Card, EmptyState, ExportLink, PageHeader, td, tdRight, th, thRight } from "@/components/ui";
import { SettingsTabs } from "../subnav";
import { TaxCodeForm } from "./tax-code-form";

export const metadata = { title: "Tax codes" };

export default async function TaxCodesPage({ searchParams }: PageProps<"/settings/tax-codes">) {
  const { db, companyId, role } = await ledgerContext();
  const sp = await searchParams;
  const [codes, settings] = await Promise.all([listTaxCodes(db, companyId), getInvoiceSettings(db, companyId)]);
  // Which taxes the company charges: owners and accountants.
  const isOwner = can(role, "accounting.settings");
  const editId = isOwner ? Number(sp.edit) || 0 : 0;

  return (
    <>
      <PageHeader
        title="Tax codes"
        subtitle="The tax rates you charge customers and are charged by suppliers. Document lines pick one, and the tax report adds them up."
        actions={codes.length > 0 ? <ExportLink href="/export/tax-codes" /> : undefined}
      />
      <SettingsTabs current="/settings/tax-codes" role={role} />

      <div className="space-y-6">
        {!settings.salesTaxAccountId && (
          <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            No tax account is chosen yet, so documents with tax can&apos;t be posted.{" "}
            <Link href="/invoices/settings" className="font-medium underline">
              Choose it in Invoice settings
            </Link>
            .
          </div>
        )}
        <Card>
          {codes.length === 0 ? (
            <EmptyState title="No tax codes yet">
              Until you add one, every invoice and bill line is saved with no tax.
            </EmptyState>
          ) : (
            <table className="w-full">
              <thead className="border-b border-neutral-200">
                <tr>
                  <th className={th}>Code</th>
                  <th className={th}>Name</th>
                  <th className={thRight}>Rate</th>
                  <th className={th}>Status</th>
                  <th className={th}></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {codes.map((c) =>
                  c.id === editId ? (
                    <tr key={c.id} className="bg-neutral-50">
                      <td className={td} colSpan={5}>
                        <TaxCodeForm
                          editing={{
                            id: c.id,
                            code: c.code,
                            name: c.name,
                            rate: formatTaxRate(c.rate).slice(0, -1),
                            isActive: c.isActive,
                            used: c.used,
                          }}
                        />
                      </td>
                    </tr>
                  ) : (
                    <tr key={c.id}>
                      <td className={`${td} font-medium text-neutral-900`}>{c.code}</td>
                      <td className={td}>{c.name}</td>
                      <td className={`${tdRight} tabular-nums`}>{formatTaxRate(c.rate)}</td>
                      <td className={td}>
                        {c.isActive ? <Badge tone="green">Active</Badge> : <Badge>Inactive</Badge>}
                        {c.used && <span className="ml-2 text-xs text-neutral-500">On posted documents</span>}
                      </td>
                      <td className={`${td} text-right`}>
                        {isOwner && (
                          <Link href={`/settings/tax-codes?edit=${c.id}`} className={btn.ghost} scroll={false}>
                            Edit
                          </Link>
                        )}
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          )}
          <div className="border-t border-neutral-200 px-4 py-4">
            {isOwner ? <TaxCodeForm /> : <p className="text-sm text-neutral-500">Only owners and accountants can add or change tax codes.</p>}
          </div>
        </Card>
        <p className="text-sm text-neutral-500">
          Tax on invoices and tax reclaimed on bills both post to the tax account chosen in{" "}
          <Link href="/invoices/settings" className="underline">
            Invoice settings
          </Link>
          . The{" "}
          <Link href="/reports/tax" className="underline">
            tax report
          </Link>{" "}
          shows both by tax code and ties to that account.
        </p>
      </div>
    </>
  );
}
