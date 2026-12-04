"use client";

import { useActionState } from "react";
import { loginAction } from "@/app/actions/auth";
import { FormError } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

export function LoginForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(loginAction, null);
  return (
    <form action={action} className="mt-4 space-y-4">
      <FormError state={state} />
      <input type="hidden" name="next" value={next} />
      <div>
        <label className={label} htmlFor="email">Email</label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          autoFocus
          defaultValue={state?.values?.email}
          className={input}
        />
      </div>
      <div>
        <label className={label} htmlFor="password">Password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" required className={input} />
      </div>
      <button type="submit" disabled={pending} className={`${btn.primary} w-full`}>
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
