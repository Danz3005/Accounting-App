"use client";

import { useActionState, useState } from "react";
import { addMemberAction } from "@/app/actions/auth";
import { FormError, submitWithoutReset } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";
import type { MemberRole } from "@/db/schema";
import { ROLE_DESCRIPTIONS, ROLE_LABELS, ROLE_ORDER } from "@/lib/auth/permissions";

export function AddMemberForm() {
  const [state, action, pending] = useActionState(addMemberAction, null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<MemberRole>("member");
  return (
    <form onSubmit={submitWithoutReset(action)} className="mt-3 space-y-3">
      <FormError state={state} />
      {state?.ok && <p className="text-sm text-emerald-700">Member added.</p>}
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-64 flex-1">
          <label className={label} htmlFor="member-email">Email</label>
          <input
            id="member-email"
            name="email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={input}
          />
        </div>
        <div>
          <label className={label} htmlFor="member-role">Role</label>
          <select
            id="member-role"
            name="role"
            value={role}
            onChange={(e) => setRole(e.target.value as MemberRole)}
            className={input}
          >
            {ROLE_ORDER.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" disabled={pending} className={btn.primary}>
          {pending ? "Adding…" : "Add member"}
        </button>
      </div>
      <p className="text-xs text-neutral-500">
        {ROLE_LABELS[role]}: {ROLE_DESCRIPTIONS[role]}
      </p>
    </form>
  );
}
