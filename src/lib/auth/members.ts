import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Executor } from "@/db";
import { companies, companyMembers, users, type Company, type MemberRole } from "@/db/schema";
import { writeAudit } from "@/lib/ledger/audit";
import { runTx } from "@/lib/ledger/tx";
import { AuthError } from "./errors";
import { can, ROLE_LABELS } from "./permissions";
import { normalizeEmail } from "./users";

export interface Membership {
  company: Company;
  role: MemberRole;
}

/** The company the user works in. The UI is single-company: the first one they belong to. */
export async function getMembership(db: Executor, userId: number): Promise<Membership | undefined> {
  const [row] = await db
    .select({ company: companies, role: companyMembers.role })
    .from(companyMembers)
    .innerJoin(companies, eq(companies.id, companyMembers.companyId))
    .where(eq(companyMembers.userId, userId))
    .orderBy(asc(companies.id))
    .limit(1);
  return row;
}

export async function getRole(db: Executor, companyId: number, userId: number): Promise<MemberRole | undefined> {
  const [row] = await db
    .select({ role: companyMembers.role })
    .from(companyMembers)
    .where(and(eq(companyMembers.companyId, companyId), eq(companyMembers.userId, userId)));
  return row?.role;
}

export async function listMembers(db: Executor, companyId: number) {
  return db
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      role: companyMembers.role,
      since: companyMembers.createdAt,
    })
    .from(companyMembers)
    .innerJoin(users, eq(users.id, companyMembers.userId))
    .where(eq(companyMembers.companyId, companyId))
    .orderBy(asc(users.name));
}

async function assertOwner(db: Executor, companyId: number, actorUserId: number) {
  if (!can(await getRole(db, companyId, actorUserId), "members.manage")) {
    throw new AuthError("FORBIDDEN", "Only an owner can manage members.");
  }
}

/** Grants a registered user access to a company. Owners only. */
export async function addMember(
  db: Executor,
  companyId: number,
  actorUserId: number,
  emailInput: string,
  role: MemberRole,
): Promise<void> {
  await runTx(db, async (tx) => {
    await assertOwner(tx, companyId, actorUserId);
    const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.email, normalizeEmail(emailInput)));
    if (!user) {
      throw new AuthError("NOT_FOUND", "No account uses that email. Ask them to register first.");
    }
    if (await getRole(tx, companyId, user.id)) throw new AuthError("VALIDATION", "That person is already a member.");
    await tx.insert(companyMembers).values({ companyId, userId: user.id, role });
    await writeAudit(tx, {
      companyId,
      entityType: "company",
      entityId: companyId,
      action: "add_member",
      details: { userId: user.id, role },
    });
  });
}

/** Removes a member. Owners only; a company always keeps at least one owner. */
export async function removeMember(
  db: Executor,
  companyId: number,
  actorUserId: number,
  userId: number,
): Promise<void> {
  await runTx(db, async (tx) => {
    await assertOwner(tx, companyId, actorUserId);
    // Lock the company's membership rows so two removals cannot both pass the owner check.
    const members = await tx
      .select({ userId: companyMembers.userId, role: companyMembers.role })
      .from(companyMembers)
      .where(eq(companyMembers.companyId, companyId))
      .for("update");
    const target = members.find((m) => m.userId === userId);
    if (!target) throw new AuthError("NOT_FOUND", "That person is not a member.");
    if (target.role === "owner" && members.filter((m) => m.role === "owner").length === 1) {
      throw new AuthError("VALIDATION", "A company needs at least one owner.");
    }
    await tx
      .delete(companyMembers)
      .where(and(eq(companyMembers.companyId, companyId), eq(companyMembers.userId, userId)));
    await writeAudit(tx, {
      companyId,
      entityType: "company",
      entityId: companyId,
      action: "remove_member",
      details: { userId },
    });
  });
}

/** Changes a member's role. Owners only; the last owner keeps the role. */
export async function changeMemberRole(
  db: Executor,
  companyId: number,
  actorUserId: number,
  userId: number,
  role: MemberRole,
): Promise<void> {
  await runTx(db, async (tx) => {
    await assertOwner(tx, companyId, actorUserId);
    // Lock the membership rows so two changes cannot both pass the owner check.
    const members = await tx
      .select({ userId: companyMembers.userId, role: companyMembers.role })
      .from(companyMembers)
      .where(eq(companyMembers.companyId, companyId))
      .for("update");
    const target = members.find((m) => m.userId === userId);
    if (!target) throw new AuthError("NOT_FOUND", "That person is not a member.");
    if (target.role === role) return;
    if (target.role === "owner" && members.filter((m) => m.role === "owner").length === 1) {
      throw new AuthError("VALIDATION", "A company needs at least one owner. Make someone else an owner first.");
    }
    await tx
      .update(companyMembers)
      .set({ role })
      .where(and(eq(companyMembers.companyId, companyId), eq(companyMembers.userId, userId)));
    await writeAudit(tx, {
      companyId,
      entityType: "company",
      entityId: companyId,
      action: "change_member_role",
      details: { userId, from: ROLE_LABELS[target.role], to: ROLE_LABELS[role] },
    });
  });
}

/** Makes a user the owner of a company (used when they create it). */
export async function addOwner(db: Executor, companyId: number, userId: number): Promise<void> {
  await db.insert(companyMembers).values({ companyId, userId, role: "owner" });
}

/**
 * Bootstrap for books created before anyone could sign in (outside the app,
 * e.g. by a script): makes the user owner of every company with no members.
 * Called only for the first account registered on the installation.
 */
export async function claimUnownedCompanies(db: Executor, userId: number): Promise<number[]> {
  return runTx(db, async (tx) => {
    const unowned = await tx
      .select({ id: companies.id })
      .from(companies)
      .leftJoin(companyMembers, eq(companyMembers.companyId, companies.id))
      .where(isNull(companyMembers.userId))
      .for("update");
    for (const c of unowned) {
      await tx.insert(companyMembers).values({ companyId: c.id, userId, role: "owner" });
      await writeAudit(tx, {
        companyId: c.id,
        entityType: "company",
        entityId: c.id,
        action: "claim_ownership",
        details: { userId },
      });
    }
    return unowned.map((c) => c.id);
  });
}

export async function countCompanies(db: Executor): Promise<number> {
  const [r] = await db.select({ n: sql<number>`COUNT(*)`.mapWith(Number) }).from(companies);
  return r.n;
}
