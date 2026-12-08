"use client";

import { useActionState, useState } from "react";
import { changeMemberRoleAction } from "@/app/actions/auth";
import { submitWithoutReset } from "@/components/action-form";
import { btn, input } from "@/components/ui";
import type { MemberRole } from "@/db/schema";
import { ROLE_LABELS, ROLE_ORDER } from "@/lib/auth/permissions";

/** An owner changes someone's role: pick it, then save. */
export function RoleForm({ userId, name, role }: { userId: number; name: string; role: MemberRole }) {
  const [state, action, pending] = useActionState(changeMemberRoleAction.bind(null, userId), null);
  const [value, setValue] = useState<MemberRole>(role);
  return (
    <form onSubmit={submitWithoutReset(action)} className="flex flex-wrap items-center gap-2">
      <select
        name="role"
        aria-label={`Role of ${name}`}
        value={value}
        onChange={(e) => setValue(e.target.value as MemberRole)}
        className={`${input} w-auto py-1`}
      >
        {ROLE_ORDER.map((r) => (
          <option key={r} value={r}>
            {ROLE_LABELS[r]}
          </option>
        ))}
      </select>
      {value !== role && (
        <button type="submit" disabled={pending} className={btn.secondary}>
          {pending ? "Saving…" : "Save"}
        </button>
      )}
      {state?.error && <p className="w-full text-xs text-red-700">{state.error}</p>}
    </form>
  );
}
