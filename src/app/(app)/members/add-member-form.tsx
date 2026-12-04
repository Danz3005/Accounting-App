"use client";

import { useActionState } from "react";
import { addMemberAction } from "@/app/actions/auth";
import { FormError } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

export function AddMemberForm() {
  const [state, action, pending] = useActionState(addMemberAction, null);
  return (
    <form action={action} className="mt-3 space-y-3">
      <FormError state={state} />
      {state?.ok && <p className="text-sm text-emerald-700">Member added.</p>}
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-64 flex-1">
          <label className={label} htmlFor="member-email">Email</label>
          <input id="member-email" name="email" type="email" required className={input} />
        </div>
        <div>
          <label className={label} htmlFor="member-role">Role</label>
          <select id="member-role" name="role" defaultValue="member" className={input}>
            <option value="member">Member</option>
            <option value="owner">Owner</option>
          </select>
        </div>
        <button type="submit" disabled={pending} className={btn.primary}>
          {pending ? "Adding…" : "Add member"}
        </button>
      </div>
    </form>
  );
}
