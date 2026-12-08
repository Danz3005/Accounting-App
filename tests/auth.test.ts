import { argon2, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auditLog, journalEntries, MEMBER_ROLES, sessions, users } from "@/db/schema";
import { AuthError } from "@/lib/auth/errors";
import {
  addMember,
  addOwner,
  changeMemberRole,
  claimUnownedCompanies,
  getMembership,
  getRole,
  listMembers,
  removeMember,
} from "@/lib/auth/members";
import { can, PERMISSIONS, requirePermission, rolesWith, ROLE_ORDER } from "@/lib/auth/permissions";
import { hashPassword, needsRehash, verifyPassword } from "@/lib/auth/password";
import { createSession, revokeAllSessions, revokeSession, SESSION_DAYS, validateSession } from "@/lib/auth/sessions";
import { authenticate, LOCK_MINUTES, MAX_FAILED_LOGINS, registerUser, setPassword } from "@/lib/auth/users";
import { safeNext } from "@/lib/auth/constants";
import { createEntry } from "@/lib/ledger";
import { runAs } from "@/lib/ledger/audit";
import { db, freshCompany } from "./helpers";

const PASSWORD = "correct horse battery";
let n = 0;
const uniqueEmail = () => `user${process.pid}-${Date.now()}-${++n}@example.test`;

async function newUser(name = "Test User") {
  const email = uniqueEmail();
  const user = await registerUser(db, { name, email, password: PASSWORD });
  return user;
}

async function expectAuthError(p: Promise<unknown>, code: AuthError["code"]) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, `expected AuthError ${code}`).toBeInstanceOf(AuthError);
  expect((err as AuthError).code).toBe(code);
  return err as AuthError;
}

describe("passwords", () => {
  it("hashes with argon2id and verifies", async () => {
    const hash = await hashPassword("s3cret passphrase");
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword("s3cret passphrase", hash)).toBe(true);
    expect(await verifyPassword("s3cret passphrasf", hash)).toBe(false);
    expect(await verifyPassword("anything", "not-a-hash")).toBe(false);
    expect(needsRehash(hash)).toBe(false);
  });

  it("accepts the same accented password however the keyboard encodes it", async () => {
    const composed = "Contraseña segura 1"; // "ñ" as one code point
    const decomposed = composed.normalize("NFD"); // "n" + combining tilde
    expect(decomposed).not.toBe(composed);
    const hash = await hashPassword(decomposed);
    expect(await verifyPassword(composed, hash)).toBe(true);
    expect(await verifyPassword(decomposed, hash)).toBe(true);
  });

  it("still accepts hashes made before normalization was added", async () => {
    const decomposed = "Contraseña antigua 1".normalize("NFD");
    // Simulate an old hash: argon2id of the raw, un-normalized password.
    const nonce = randomBytes(16);
    const raw = await new Promise<Buffer>((resolve, reject) =>
      argon2(
        "argon2id",
        { message: decomposed, nonce, memory: 19456, passes: 2, parallelism: 1, tagLength: 32 },
        (err, key) => (err ? reject(err) : resolve(key)),
      ),
    );
    const b64 = (b: Buffer) => b.toString("base64").replace(/=+$/, "");
    const legacy = `$argon2id$v=19$m=19456,t=2,p=1$${b64(nonce)}$${b64(raw)}`;
    expect(await verifyPassword(decomposed, legacy)).toBe(true);
    expect(await verifyPassword("something else entirely", legacy)).toBe(false);
  });

  it("salts every hash", async () => {
    expect(await hashPassword("same")).not.toBe(await hashPassword("same"));
  });
});

describe("registration", () => {
  it("normalizes the email and never stores the plain password", async () => {
    const email = `  Mixed.Case${Date.now()}@Example.TEST `;
    const user = await registerUser(db, { name: " Ada ", email, password: PASSWORD });
    expect(user.email).toBe(email.trim().toLowerCase());
    expect(user.name).toBe("Ada");
    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row.passwordHash).not.toContain(PASSWORD);
    expect(row.passwordHash.startsWith("$argon2id$")).toBe(true);
  });

  it("rejects duplicate emails, regardless of case", async () => {
    const user = await newUser();
    await expectAuthError(
      registerUser(db, { name: "Copy", email: user.email.toUpperCase(), password: PASSWORD }),
      "EMAIL_TAKEN",
    );
  });

  it("rejects short passwords and invalid emails", async () => {
    await expectAuthError(registerUser(db, { name: "A", email: uniqueEmail(), password: "short" }), "VALIDATION");
    await expectAuthError(registerUser(db, { name: "A", email: "not-an-email", password: PASSWORD }), "VALIDATION");
    await expectAuthError(registerUser(db, { name: " ", email: uniqueEmail(), password: PASSWORD }), "VALIDATION");
  });
});

describe("login", () => {
  it("accepts the right password and records the login", async () => {
    const user = await newUser();
    const result = await authenticate(db, user.email.toUpperCase(), PASSWORD);
    expect(result).toEqual(user);
    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row.lastLoginAt).not.toBeNull();
  });

  it("gives the same error for a wrong password and an unknown email", async () => {
    const user = await newUser();
    const wrong = await expectAuthError(authenticate(db, user.email, "wrong password!"), "INVALID_CREDENTIALS");
    const unknown = await expectAuthError(authenticate(db, uniqueEmail(), PASSWORD), "INVALID_CREDENTIALS");
    expect(wrong.message).toBe(unknown.message);
  });

  it("locks the account after repeated failures, then unlocks with time", async () => {
    const user = await newUser();
    const t0 = new Date("2026-06-01T10:00:00Z");
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) {
      await expectAuthError(authenticate(db, user.email, "wrong password!", t0), "INVALID_CREDENTIALS");
    }
    // Even the right password is refused while locked.
    await expectAuthError(authenticate(db, user.email, PASSWORD, t0), "LOCKED");

    const later = new Date(t0.getTime() + (LOCK_MINUTES + 1) * 60_000);
    expect(await authenticate(db, user.email, PASSWORD, later)).toEqual(user);
    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row.failedLoginCount).toBe(0);
    expect(row.lockedUntil).toBeNull();
  });

  it("a successful login resets the failure count", async () => {
    const user = await newUser();
    for (let i = 0; i < MAX_FAILED_LOGINS - 1; i++) {
      await expectAuthError(authenticate(db, user.email, "nope nope nope"), "INVALID_CREDENTIALS");
    }
    await authenticate(db, user.email, PASSWORD);
    // One more failure does not lock, because the count started over.
    await expectAuthError(authenticate(db, user.email, "nope nope nope"), "INVALID_CREDENTIALS");
    expect(await authenticate(db, user.email, PASSWORD)).toEqual(user);
  });
});

describe("password reset", () => {
  it("sets a new password, clears the lockout, and signs out every session", async () => {
    const user = await newUser();
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) {
      await expectAuthError(authenticate(db, user.email, "wrong password!"), "INVALID_CREDENTIALS");
    }
    await expectAuthError(authenticate(db, user.email, PASSWORD), "LOCKED");
    const session = await createSession(db, user.id);

    await setPassword(db, user.id, "a brand new passphrase");

    expect(await validateSession(db, session.token)).toBeNull();
    await expectAuthError(authenticate(db, user.email, PASSWORD), "INVALID_CREDENTIALS");
    expect(await authenticate(db, user.email, "a brand new passphrase")).toEqual(user);
  });

  it("enforces the password rules and needs an existing user", async () => {
    const user = await newUser();
    await expectAuthError(setPassword(db, user.id, "short"), "VALIDATION");
    await expectAuthError(setPassword(db, 999_999_999, "a long enough password"), "NOT_FOUND");
  });
});

describe("sessions", () => {
  it("stores only a hash of the token and validates it", async () => {
    const user = await newUser();
    const { token, expiresAt } = await createSession(db, user.id);
    expect(token.length).toBeGreaterThanOrEqual(43);
    const rows = await db.select().from(sessions).where(eq(sessions.userId, user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].id).not.toBe(token);
    expect(rows[0].id).toMatch(/^[0-9a-f]{64}$/);

    const s = await validateSession(db, token);
    expect(s?.user).toEqual(user);
    expect(s?.expiresAt.getTime()).toBe(expiresAt.getTime());
    expect(await validateSession(db, `${token}x`)).toBeNull();
    expect(await validateSession(db, "")).toBeNull();
  });

  it("expires, renews near expiry, and can be revoked", async () => {
    const user = await newUser();
    const t0 = new Date("2026-01-01T00:00:00Z");
    const { token } = await createSession(db, user.id, t0);
    const day = 86_400_000;

    // Early on: valid, not renewed.
    expect((await validateSession(db, token, new Date(t0.getTime() + day)))?.renewed).toBe(false);
    // Late in its life: extended when renewal is allowed.
    const late = new Date(t0.getTime() + (SESSION_DAYS - 2) * day);
    expect((await validateSession(db, token, late, { renew: false }))?.renewed).toBe(false);
    const renewed = await validateSession(db, token, late, { renew: true });
    expect(renewed?.renewed).toBe(true);
    expect(renewed!.expiresAt.getTime()).toBe(late.getTime() + SESSION_DAYS * day);
    // Past expiry: gone.
    expect(await validateSession(db, token, new Date(late.getTime() + (SESSION_DAYS + 1) * day))).toBeNull();

    const second = await createSession(db, user.id);
    await revokeSession(db, second.token);
    expect(await validateSession(db, second.token)).toBeNull();

    const a = await createSession(db, user.id);
    const b = await createSession(db, user.id);
    await revokeAllSessions(db, user.id);
    expect(await validateSession(db, a.token)).toBeNull();
    expect(await validateSession(db, b.token)).toBeNull();
  });
});

describe("company membership", () => {
  it("only owners manage members, and the last owner cannot be removed", async () => {
    const { companyId } = await freshCompany();
    const owner = await newUser("Owner");
    const member = await newUser("Member");
    await addOwner(db, companyId, owner.id);

    await addMember(db, companyId, owner.id, member.email, "member");
    expect(await getRole(db, companyId, member.id)).toBe("member");
    expect((await listMembers(db, companyId)).map((m) => m.email).sort()).toEqual(
      [owner.email, member.email].sort(),
    );

    // Members cannot manage members.
    const outsider = await newUser("Outsider");
    await expectAuthError(addMember(db, companyId, member.id, outsider.email, "member"), "FORBIDDEN");
    await expectAuthError(removeMember(db, companyId, member.id, owner.id), "FORBIDDEN");

    await expectAuthError(addMember(db, companyId, owner.id, uniqueEmail(), "member"), "NOT_FOUND");
    await expectAuthError(addMember(db, companyId, owner.id, member.email, "member"), "VALIDATION");
    await expectAuthError(removeMember(db, companyId, owner.id, owner.id), "VALIDATION");

    await removeMember(db, companyId, owner.id, member.id);
    expect(await getRole(db, companyId, member.id)).toBeUndefined();
    expect(await getMembership(db, member.id)).toBeUndefined();
  });

  it("the bootstrap claim makes a user owner of books without members", async () => {
    const { companyId } = await freshCompany();
    const user = await newUser("First");
    const claimed = await claimUnownedCompanies(db, user.id);
    expect(claimed).toContain(companyId);
    expect(await getRole(db, companyId, user.id)).toBe("owner");

    // Books that already have an owner are never claimed.
    const other = await newUser("Second");
    expect(await claimUnownedCompanies(db, other.id)).not.toContain(companyId);
  });
});

describe("accountability", () => {
  it("records who created and posted an entry, and who acted in the audit log", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    const user = await newUser("Bookkeeper");
    await addOwner(db, companyId, user.id);

    const entry = await runAs({ userId: user.id, email: user.email }, () =>
      createEntry(
        db,
        companyId,
        {
          date: "2026-03-03",
          description: "Cash sale",
          lines: [
            { accountId: cash, debit: "25" },
            { accountId: revenue, credit: "25" },
          ],
        },
        { post: true },
      ),
    );
    expect(entry.createdBy).toEqual({ id: user.id, name: "Bookkeeper" });
    expect(entry.postedBy).toEqual({ id: user.id, name: "Bookkeeper" });

    const [row] = await db.select().from(journalEntries).where(eq(journalEntries.id, entry.id));
    expect(row.postedBy).toBe(user.id);

    const audit = await db.select().from(auditLog).where(eq(auditLog.entityId, entry.id));
    const forEntry = audit.filter((a) => a.entityType === "journal_entry");
    expect(forEntry.map((a) => a.action).sort()).toEqual(["create", "post"]);
    for (const a of forEntry) {
      expect(a.actorUserId).toBe(user.id);
      expect(a.actor).toBe(user.email);
    }
  });
});

describe("post-login redirect", () => {
  it("only allows same-site paths", () => {
    expect(safeNext("/journal?status=draft")).toBe("/journal?status=draft");
    expect(safeNext("https://evil.example")).toBe("/");
    expect(safeNext("//evil.example")).toBe("/");
    expect(safeNext("/\\evil.example")).toBe("/");
    expect(safeNext(undefined)).toBe("/");
    expect(safeNext(["/a"])).toBe("/");
  });
});

describe("roles and permissions", () => {
  it("every role has a fixed set of permissions", () => {
    expect([...ROLE_ORDER].sort()).toEqual([...MEMBER_ROLES].sort());
    // Owners can do everything.
    for (const p of PERMISSIONS) expect(can("owner", p), p).toBe(true);
    // Accountants run the books and their accounting settings, but not people or modules.
    expect(PERMISSIONS.filter((p) => can("accountant", p))).toEqual([
      "books.write",
      "periods.manage",
      "accounting.settings",
      "reconciliation.reopen",
      "audit.view",
    ]);
    // Bookkeepers enter transactions and nothing else.
    expect(PERMISSIONS.filter((p) => can("member", p))).toEqual(["books.write"]);
    // Viewers change nothing.
    expect(PERMISSIONS.filter((p) => can("viewer", p))).toEqual([]);
    // Nobody without a role.
    expect(can(undefined, "books.write")).toBe(false);

    expect(rolesWith("periods.manage")).toEqual(["owner", "accountant"]);
    expect(rolesWith("members.manage")).toEqual(["owner"]);
  });

  it("refuses with a message that says who may do it", () => {
    const denied = (role: (typeof MEMBER_ROLES)[number], p: (typeof PERMISSIONS)[number]) => {
      try {
        requirePermission(role, p);
      } catch (err) {
        expect(err).toBeInstanceOf(AuthError);
        expect((err as AuthError).code).toBe("FORBIDDEN");
        return (err as AuthError).message;
      }
      return null;
    };
    expect(denied("owner", "members.manage")).toBeNull();
    expect(denied("accountant", "periods.manage")).toBeNull();
    expect(denied("member", "periods.manage")).toBe("Only owners and accountants can close and reopen periods.");
    expect(denied("accountant", "features.manage")).toBe("Only owners can switch modules on and off.");
    expect(denied("viewer", "books.write")).toBe("Your role (Viewer) can view these books but not change them.");
    expect(denied("viewer", "audit.view")).toBe("Only owners and accountants can see the audit log.");
  });

  it("owners change roles; the last owner keeps the role", async () => {
    const { companyId } = await freshCompany();
    const owner = await newUser("Owner");
    const other = await newUser("Other");
    await addOwner(db, companyId, owner.id);
    await addMember(db, companyId, owner.id, other.email, "viewer");
    expect(await getRole(db, companyId, other.id)).toBe("viewer");

    // Only owners change roles, also not their own.
    await expectAuthError(changeMemberRole(db, companyId, other.id, other.id, "owner"), "FORBIDDEN");
    await expectAuthError(changeMemberRole(db, companyId, other.id, owner.id, "viewer"), "FORBIDDEN");

    await runAs({ userId: owner.id, email: owner.email }, () =>
      changeMemberRole(db, companyId, owner.id, other.id, "accountant"),
    );
    expect(await getRole(db, companyId, other.id)).toBe("accountant");
    const audit = (await db.select().from(auditLog).where(eq(auditLog.companyId, companyId))).filter(
      (a) => a.action === "change_member_role",
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].actorUserId).toBe(owner.id);
    expect(audit[0].details).toMatchObject({ userId: other.id, from: "Viewer", to: "Accountant" });

    // The same role again changes nothing and writes no audit row.
    await changeMemberRole(db, companyId, owner.id, other.id, "accountant");
    expect(
      (await db.select().from(auditLog).where(eq(auditLog.companyId, companyId))).filter(
        (a) => a.action === "change_member_role",
      ),
    ).toHaveLength(1);

    // An accountant still can't manage people.
    await expectAuthError(changeMemberRole(db, companyId, other.id, owner.id, "member"), "FORBIDDEN");
    const outsider = await newUser("Outsider");
    await expectAuthError(addMember(db, companyId, other.id, outsider.email, "viewer"), "FORBIDDEN");
    await expectAuthError(changeMemberRole(db, companyId, owner.id, outsider.id, "member"), "NOT_FOUND");

    // The only owner can't step down...
    await expectAuthError(changeMemberRole(db, companyId, owner.id, owner.id, "accountant"), "VALIDATION");
    // ...until there is a second owner.
    await changeMemberRole(db, companyId, owner.id, other.id, "owner");
    await changeMemberRole(db, companyId, owner.id, owner.id, "viewer");
    expect(await getRole(db, companyId, owner.id)).toBe("viewer");
    await expectAuthError(changeMemberRole(db, companyId, other.id, other.id, "member"), "VALIDATION");
  });
});
