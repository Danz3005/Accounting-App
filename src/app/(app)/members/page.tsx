import { ledgerContext } from "@/lib/context";
import { listMembers } from "@/lib/auth/members";
import { formatDate } from "@/lib/dates";
import { removeMemberAction } from "@/app/actions/auth";
import { ActionButton } from "@/components/action-form";
import { Badge, Card, PageHeader, td, th } from "@/components/ui";
import { AddMemberForm } from "./add-member-form";

export const metadata = { title: "Members" };

export default async function MembersPage() {
  const { db, company, companyId, user, role } = await ledgerContext();
  const members = await listMembers(db, companyId);
  const isOwner = role === "owner";
  const ownerCount = members.filter((m) => m.role === "owner").length;

  return (
    <>
      <PageHeader
        title="Members"
        subtitle={`People who can access the books of ${company.name}. Owners can add and remove members.`}
      />
      {isOwner && (
        <Card className="mb-6 p-4">
          <h2 className="text-sm font-semibold">Add a member</h2>
          <p className="mt-1 text-sm text-slate-500">They need to register an account first, then add them by email.</p>
          <AddMemberForm />
        </Card>
      )}
      <Card>
        <table className="w-full">
          <thead className="bg-slate-50">
            <tr>
              <th className={th}>Name</th>
              <th className={th}>Email</th>
              <th className={th}>Role</th>
              <th className={th}>Member since</th>
              <th className={th}></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {members.map((m) => (
              <tr key={m.userId}>
                <td className={`${td} font-medium text-slate-900`}>
                  {m.name}
                  {m.userId === user.id && <span className="ml-2 text-xs font-normal text-slate-500">(you)</span>}
                </td>
                <td className={td}>{m.email}</td>
                <td className={td}>{m.role === "owner" ? <Badge tone="blue">Owner</Badge> : <Badge>Member</Badge>}</td>
                <td className={td}>{formatDate(m.since.toISOString().slice(0, 10))}</td>
                <td className={`${td} text-right`}>
                  {isOwner && !(m.role === "owner" && ownerCount === 1) && (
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
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
