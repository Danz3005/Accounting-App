"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { MEMBER_ROLES } from "@/db/schema";
import { registrationOpen, safeNext } from "@/lib/auth/constants";
import { AuthError } from "@/lib/auth/errors";
import { addMember, changeMemberRole, claimUnownedCompanies, getMembership, removeMember } from "@/lib/auth/members";
import { requireUser, signIn, signOut } from "@/lib/auth/session";
import { authenticate, countUsers, registerUser } from "@/lib/auth/users";
import { runAs } from "@/lib/ledger/audit";
import { toState, type ActionState } from "./state";

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

export async function loginAction(_: ActionState, form: FormData): Promise<ActionState> {
  const values = { email: field(form, "email") };
  try {
    const user = await authenticate(getDb(), String(form.get("email") ?? ""), String(form.get("password") ?? ""));
    await signIn(user.id);
  } catch (err) {
    return { ...toState(err), values };
  }
  redirect(safeNext(form.get("next")));
}

export async function registerAction(_: ActionState, form: FormData): Promise<ActionState> {
  const values = { name: field(form, "name"), email: field(form, "email") };
  try {
    if (!registrationOpen()) throw new AuthError("FORBIDDEN", "Registration is closed. Ask an owner for access.");
    const password = String(form.get("password") ?? "");
    if (password !== String(form.get("confirm") ?? "")) {
      return { error: "The passwords do not match.", values };
    }
    const db = getDb();
    const user = await registerUser(db, {
      name: String(form.get("name") ?? ""),
      email: String(form.get("email") ?? ""),
      password,
    });
    // The first account on an installation takes ownership of any books that
    // exist with no members (created outside the app, e.g. by a script).
    if ((await countUsers(db)) === 1) {
      await runAs({ userId: user.id, email: user.email }, () => claimUnownedCompanies(db, user.id));
    }
    await signIn(user.id);
  } catch (err) {
    return { ...toState(err), values };
  }
  redirect("/");
}

export async function logoutAction(): Promise<void> {
  await signOut();
  redirect("/login");
}

async function asOwnerContext() {
  const user = await requireUser({ renew: true });
  const db = getDb();
  const membership = await getMembership(db, user.id);
  if (!membership) throw new AuthError("FORBIDDEN", "You do not have access to these books.");
  return { db, user, companyId: membership.company.id };
}

export async function addMemberAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const role = String(form.get("role"));
    if (!(MEMBER_ROLES as readonly string[]).includes(role)) return { error: "Choose a role." };
    const { db, user, companyId } = await asOwnerContext();
    await runAs({ userId: user.id, email: user.email }, () =>
      addMember(db, companyId, user.id, String(form.get("email") ?? ""), role as (typeof MEMBER_ROLES)[number]),
    );
  } catch (err) {
    return toState(err);
  }
  revalidatePath("/members");
  return { ok: true };
}

export async function changeMemberRoleAction(userId: number, _: ActionState, form: FormData): Promise<ActionState> {
  try {
    const role = String(form.get("role"));
    if (!(MEMBER_ROLES as readonly string[]).includes(role)) return { error: "Choose a role." };
    const { db, user, companyId } = await asOwnerContext();
    await runAs({ userId: user.id, email: user.email }, () =>
      changeMemberRole(db, companyId, user.id, userId, role as (typeof MEMBER_ROLES)[number]),
    );
  } catch (err) {
    return toState(err);
  }
  // Roles decide what every page shows.
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function removeMemberAction(userId: number, _: ActionState): Promise<ActionState> {
  try {
    const { db, user, companyId } = await asOwnerContext();
    await runAs({ userId: user.id, email: user.email }, () => removeMember(db, companyId, user.id, userId));
  } catch (err) {
    return toState(err);
  }
  revalidatePath("/members");
  return { ok: true };
}
