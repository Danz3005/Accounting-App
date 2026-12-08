import type { MemberRole } from "@/db/schema";
import { AuthError } from "./errors";

// Who may do what in a company's books. Every person has one role per
// company; a role is a fixed set of permissions. Pages may hide what a role
// can't do, but the check that counts is in the server actions (`asMember`).

export const PERMISSIONS = [
  /** Day-to-day bookkeeping: documents, payments, banking, journal entries, stock, and their settings. */
  "books.write",
  /** Closing and reopening periods, adding fiscal years. */
  "periods.manage",
  /** Tax codes, currencies and the exchange difference accounts. */
  "accounting.settings",
  /** Unlocking a finished bank reconciliation. */
  "reconciliation.reopen",
  /** Reading and exporting the audit log. */
  "audit.view",
  /** Switching optional modules on and off. */
  "features.manage",
  /** Adding and removing people and changing their roles. */
  "members.manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<MemberRole, readonly Permission[]> = {
  owner: PERMISSIONS,
  accountant: ["books.write", "periods.manage", "accounting.settings", "reconciliation.reopen", "audit.view"],
  member: ["books.write"],
  viewer: [],
};

/** Most powerful first: the order roles are listed in. */
export const ROLE_ORDER: readonly MemberRole[] = ["owner", "accountant", "member", "viewer"];

export const ROLE_LABELS: Record<MemberRole, string> = {
  owner: "Owner",
  accountant: "Accountant",
  member: "Bookkeeper",
  viewer: "Viewer",
};

export const ROLE_DESCRIPTIONS: Record<MemberRole, string> = {
  owner: "Everything, including people, roles and modules.",
  accountant: "The books, plus closing periods, tax codes, currencies and the audit log.",
  member: "Day-to-day bookkeeping: invoices, bills, payments, banking and journal entries.",
  viewer: "Can read everything and export it, but change nothing.",
};

/** What each permission lets someone do, for the table on the Members page and for error messages. */
export const PERMISSION_LABELS: Record<Permission, string> = {
  "books.write": "Enter and change transactions",
  "periods.manage": "Close and reopen periods",
  "accounting.settings": "Change tax codes and currencies",
  "reconciliation.reopen": "Reopen a finished bank reconciliation",
  "audit.view": "See the audit log",
  "features.manage": "Switch modules on and off",
  "members.manage": "Manage people and roles",
};

export function can(role: MemberRole | null | undefined, permission: Permission): boolean {
  return role ? ROLE_PERMISSIONS[role].includes(permission) : false;
}

export function rolesWith(permission: Permission): MemberRole[] {
  return ROLE_ORDER.filter((r) => can(r, permission));
}

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** "Only owners and accountants can close and reopen periods." */
export function permissionDenied(role: MemberRole, permission: Permission): string {
  if (permission === "books.write") {
    return `Your role (${ROLE_LABELS[role]}) can view these books but not change them.`;
  }
  const allowed = rolesWith(permission).map((r) => `${lower(ROLE_LABELS[r])}s`);
  const who = allowed.length > 1 ? `${allowed.slice(0, -1).join(", ")} and ${allowed.at(-1)}` : allowed[0];
  return `Only ${who} can ${lower(PERMISSION_LABELS[permission])}.`;
}

/** Throws a FORBIDDEN AuthError (safe to show) unless the role has the permission. */
export function requirePermission(role: MemberRole, permission: Permission): void {
  if (!can(role, permission)) throw new AuthError("FORBIDDEN", permissionDenied(role, permission));
}
