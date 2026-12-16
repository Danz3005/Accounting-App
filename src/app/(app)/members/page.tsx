import { ledgerContext } from "@/lib/context";
import { listMembers } from "@/lib/auth/members";
import { can, PERMISSION_LABELS, PERMISSIONS, ROLE_DESCRIPTIONS, ROLE_LABELS, ROLE_ORDER } from "@/lib/auth/permissions";
import { formatDate } from "@/lib/dates";
import { removeMemberAction } from "@/app/actions/auth";
import { ActionButton } from "@/components/action-form";
import { CheckIcon } from "@/components/icons";
import { Badge, Card, PageHeader, td, th, TableScroll, BoxTitle } from "@/components/ui";
import { AddMemberForm } from "./add-member-form";
import { RoleForm } from "./role-form";

export const metadata = { title: "Members" };

export default async function MembersPage() {
  const { db, company, companyId, user, role } = await ledgerContext();
  const members = await listMembers(db, companyId);
  const canManage = can(role, "members.manage");
  const ownerCount = members.filter((m) => m.role === "owner").length;

  return (
    <>
      <PageHeader
        title="Members"
        subtitle={`People who can access the books of ${company.name}. Owners add and remove people and set their roles.`}
      />
      {canManage && (
        <Card className="mb-6 p-4">
          <h2 className="text-sm font-semibold">Add a member</h2>
          <p className="mt-1 text-sm text-neutral-500">They need to register an account first, then add them by email.</p>
          <AddMemberForm />
        </Card>
      )}
      <BoxTitle count={members.length}>All members</BoxTitle>
      <Card className="mb-6">
        <TableScroll>
          <table className="w-full">
            <thead className="border-b border-slate-200">
              <tr>
                <th className={th}>Name</th>
                <th className={th}>Email</th>
                <th className={th}>Role</th>
                <th className={th}>Member since</th>
                <th className={th}></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {members.map((m) => {
                // The last owner keeps the role and the membership: someone must be able to manage access.
                const lastOwner = m.role === "owner" && ownerCount === 1;
                return (
                  <tr key={m.userId}>
                    <td className={`${td} font-medium text-slate-900`}>
                      {m.name}
                      {m.userId === user.id && <span className="ml-2 text-xs font-normal text-slate-500">(you)</span>}
                    </td>
                    <td className={td}>{m.email}</td>
                    <td className={td}>
                      {canManage && !lastOwner ? (
                        <RoleForm key={m.role} userId={m.userId} name={m.name} role={m.role} />
                      ) : (
                        <Badge tone={m.role === "owner" ? "info" : undefined}>{ROLE_LABELS[m.role]}</Badge>
                      )}
                    </td>
                    <td className={td}>{formatDate(m.since.toISOString().slice(0, 10))}</td>
                    <td className={`${td} text-right`}>
                      {canManage && !lastOwner && (
                        <ActionButton
                          action={removeMemberAction.bind(null, m.userId)}
                          variant="danger"
                          confirm={`Remove ${m.name}? They will lose access to these books.`}
                        >
                          Remove
                        </ActionButton>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableScroll>
      </Card>
      <BoxTitle>What each role can do</BoxTitle>
      <Card>
        <p className="border-b border-slate-200 px-4 py-3 text-sm text-slate-600">Everyone can read the books, run reports and export them.</p>
        <TableScroll>
          <table className="w-full">
            <thead className="border-b border-slate-200">
              <tr>
                <th className={th}>
                  <span className="sr-only">Permission</span>
                </th>
                {ROLE_ORDER.map((r) => (
                  <th key={r} className={`${th} text-center`} title={ROLE_DESCRIPTIONS[r]}>
                    {ROLE_LABELS[r]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {PERMISSIONS.map((p) => (
                <tr key={p}>
                  <td className={td}>{PERMISSION_LABELS[p]}</td>
                  {ROLE_ORDER.map((r) => (
                    <td key={r} className={`${td} text-center`}>
                      {can(r, p) ? (
                        <span className="inline-flex text-slate-900" role="img" aria-label="Yes">
                          <CheckIcon size={16} />
                        </span>
                      ) : (
                        <span className="text-slate-300" role="img" aria-label="No">
                          –
                        </span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </Card>
    </>
  );
}
