"use client";

import { useActionState } from "react";
import { registerAction } from "@/app/actions/auth";
import { FormError } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

export function RegisterForm({ passwordMin }: { passwordMin: number }) {
  const [state, action, pending] = useActionState(registerAction, null);
  return (
    <form action={action} className="mt-4 space-y-4">
      <FormError state={state} />
      <div>
        <label className={label} htmlFor="name">Full name</label>
        <input
          id="name"
          name="name"
          autoComplete="name"
          required
          maxLength={200}
          autoFocus
          defaultValue={state?.values?.name}
          className={input}
        />
      </div>
      <div>
        <label className={label} htmlFor="email">Email</label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          maxLength={254}
          defaultValue={state?.values?.email}
          className={input}
        />
      </div>
      <div>
        <label className={label} htmlFor="password">Password</label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={passwordMin}
          maxLength={128}
          className={input}
        />
        <p className="mt-1 text-xs text-neutral-500">At least {passwordMin} characters. A passphrase works well.</p>
      </div>
      <div>
        <label className={label} htmlFor="confirm">Confirm password</label>
        <input
          id="confirm"
          name="confirm"
          type="password"
          autoComplete="new-password"
          required
          minLength={passwordMin}
          maxLength={128}
          className={input}
        />
      </div>
      <button type="submit" disabled={pending} className={`${btn.primary} w-full`}>
        {pending ? "Creating account…" : "Create account"}
      </button>
    </form>
  );
}
