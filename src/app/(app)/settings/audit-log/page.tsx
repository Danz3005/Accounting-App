import Link from "next/link";
import { notFound } from "next/navigation";
import { can } from "@/lib/auth/permissions";
import { ledgerContext } from "@/lib/context";
import {
  AUDIT_ENTITY_LABELS,
  AUDIT_ENTITY_TYPES,
  auditActors,
  auditEntityHref,
  formatAuditDetails,
  listAuditLog,
  type AuditEntityType,
} from "@/lib/ledger/audit";
import { isIsoDate } from "@/lib/dates";
import { FilterForm } from "@/components/filter-form";
import { btn, Card, EmptyState, ExportLink, input, label, PageHeader, td, th, TableScroll, rowClickable, rowLink, BoxTitle } from "@/components/ui";
import { SettingsTabs } from "../subnav";

export const metadata = { title: "Audit log" };

const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");

export default async function AuditLogPage({ searchParams }: PageProps<"/settings/audit-log">) {
  const { db, companyId, role } = await ledgerContext();
  if (!can(role, "audit.view")) notFound();
  const sp = await searchParams;
  const entityType = (AUDIT_ENTITY_TYPES as readonly string[]).includes(str(sp.type)) ? str(sp.type) : "";
  const user = Number(str(sp.user)) || undefined;
  const from = isIsoDate(str(sp.from)) ? str(sp.from) : "";
  const to = isIsoDate(str(sp.to)) ? str(sp.to) : "";
  const cursor = Number(str(sp.before)) || undefined;

  const [page, actors] = await Promise.all([
    listAuditLog(db, companyId, {
      entityType: entityType || undefined,
      actorUserId: user,
      from: from || undefined,
      to: to || undefined,
      cursor,
    }),
    auditActors(db, companyId),
  ]);
  const filters = new URLSearchParams(
    Object.entries({ type: entityType, user: user ? String(user) : "", from, to }).filter(([, v]) => v),
  );
  const olderHref = page.nextCursor ? `?${new URLSearchParams([...filters, ["before", String(page.nextCursor)]])}` : null;
  const time = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

  return (
    <>
      <PageHeader
        title="Audit log"
        subtitle="Every change made in this company's books, who made it and when. Visible to owners and accountants."
        actions={<ExportLink href={`/export/audit-log?${filters}`} />}
      />
      <SettingsTabs current="/settings/audit-log" role={role} />
      <FilterForm
        action="/settings/audit-log"
        submitLabel="Filter"
        after={
          filters.size > 0 && (
            <Link href="/settings/audit-log" className={btn.ghost}>
              Clear
            </Link>
          )
        }
      >
        <div>
          <label className={label} htmlFor="type">Record</label>
          <select id="type" name="type" defaultValue={entityType} className={input}>
            <option value="">All records</option>
            {AUDIT_ENTITY_TYPES.map((t) => (
              <option key={t} value={t}>
                {AUDIT_ENTITY_LABELS[t]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="user">User</label>
          <select id="user" name="user" defaultValue={user ? String(user) : ""} className={input}>
            <option value="">Everyone</option>
            {actors
              .filter((a) => a.actorUserId)
              .map((a) => (
                <option key={a.actorUserId} value={String(a.actorUserId)}>
                  {a.actor ?? `User ${a.actorUserId}`}
                </option>
              ))}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="from">From</label>
          <input id="from" name="from" type="date" defaultValue={from} className={input} />
        </div>
        <div>
          <label className={label} htmlFor="to">To</label>
          <input id="to" name="to" type="date" defaultValue={to} className={input} />
        </div>
      </FilterForm>
      <BoxTitle>Changes</BoxTitle>
      <Card>
        {page.rows.length === 0 ? (
          <EmptyState title="No changes match these filters" />
        ) : (
          <TableScroll>
            <table className="w-full">
              <thead className="border-b border-slate-200">
                <tr>
                  <th className={`${th} w-44`}>When</th>
                  <th className={th}>User</th>
                  <th className={th}>Action</th>
                  <th className={th}>Record</th>
                  <th className={th}>Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {page.rows.map((r) => {
                  const href = auditEntityHref(r.entityType, r.entityId);
                  const what = `${AUDIT_ENTITY_LABELS[r.entityType as AuditEntityType] ?? r.entityType} #${r.entityId}`;
                  return (
                    <tr key={r.id} className={`align-top ${rowClickable}`}>
                      <td className={`${td} whitespace-nowrap text-slate-500`}>{time.format(r.createdAt)}</td>
                      <td className={td}>{r.actor ?? <span className="text-slate-400">System</span>}</td>
                      <td className={`${td} whitespace-nowrap`}>{r.action.replaceAll("_", " ")}</td>
                      <td className={`${td} whitespace-nowrap`}>
                        {href ? (
                          <Link href={href} className={`hover:underline ${rowLink}`}>
                            {what}
                          </Link>
                        ) : (
                          what
                        )}
                      </td>
                      <td className={`${td} max-w-md break-words text-xs text-slate-500`}>
                        {formatAuditDetails(r.details)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableScroll>
        )}
      </Card>
      <div className="mt-4 flex justify-between text-sm">
        {cursor ? (
          <Link href={`?${filters}`} className={btn.secondary}>
            ← Newest
          </Link>
        ) : (
          <span />
        )}
        {olderHref && (
          <Link href={olderHref} className={btn.secondary}>
            Older →
          </Link>
        )}
      </div>
    </>
  );
}
