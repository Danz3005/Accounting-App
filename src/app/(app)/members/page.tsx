import { ledgerContext } from "@/lib/context";
import { listMembers } from "@/lib/auth/members";
import { can, PERMISSION_LABELS, PERMISSIONS, ROLE_DESCRIPTIONS, ROLE_LABELS, ROLE_ORDER } from "@/lib/auth/permissions";
import { formatDate } from "@/lib/dates";
import { removeMemberAction } from "@/app/actions/auth";
import { ActionButton } from "@/components/action-form";
import { Badge, Card, PageHeader, td, th } from "@/components/ui";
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
      <Card className="mb-6 overflow-x-auto">
        <table className="w-full">
          <thead className="border-b border-neutral-200">
            <tr>
              <th className={th}>Name</th>
              <th className={th}>Email</th>
              <th className={th}>Role</th>
              <th className={th}>Member since</th>
              <th className={th}></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {members.map((m) => {
              // The last owner keeps the role and the membership: someone must be able to manage access.
              const lastOwner = m.role === "owner" && ownerCount === 1;
              return (
                <tr key={m.userId}>
                  <td className={`${td} font-medium text-neutral-900`}>
                    {m.name}
                    {m.userId === user.id && <span className="ml-2 text-xs font-normal text-neutral-500">(you)</span>}
                  </td>
                  <td className={td}>{m.email}</td>
                  <td className={td}>
                    {canManage && !lastOwner ? (
                      <RoleForm key={m.role} userId={m.userId} name={m.name} role={m.role} />
                    ) : (
                      <Badge tone={m.role === "owner" ? "blue" : undefined}>{ROLE_LABELS[m.role]}</Badge>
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
      </Card>
      <Card className="overflow-x-auto">
        <div className="border-b border-neutral-100 px-4 py-3">
          <h2 className="text-sm font-semibold">What each role can do</h2>
          <p className="mt-1 text-sm text-neutral-500">Everyone can read the books, run reports and export them.</p>
        </div>
        <table className="w-full">
          <thead className="border-b border-neutral-200">
            <tr>
              <th className={th}></th>
              {ROLE_ORDER.map((r) => (
                <th key={r} className={`${th} text-center`} title={ROLE_DESCRIPTIONS[r]}>
                  {ROLE_LABELS[r]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {PERMISSIONS.map((p) => (
              <tr key={p}>
                <td className={td}>{PERMISSION_LABELS[p]}</td>
                {ROLE_ORDER.map((r) => (
                  <td key={r} className={`${td} text-center`}>
                    {can(r, p) ? (
                      <span className="text-emerald-700" aria-label="Yes">✓</span>
                    ) : (
                      <span className="text-neutral-300" aria-label="No">–</span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
