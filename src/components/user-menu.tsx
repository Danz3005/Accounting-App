import { logoutAction } from "@/app/actions/auth";
import { getCurrentUser } from "@/lib/auth/session";

export async function UserMenu() {
  const user = await getCurrentUser();
  if (!user) return null;
  return (
    <div className="flex items-center justify-between gap-2 px-3">
      <div className="min-w-0">
        <div className="truncate text-sm font-medium text-neutral-950">{user.name}</div>
        <div className="truncate text-xs text-neutral-500">{user.email}</div>
      </div>
      <form action={logoutAction}>
        <button
          type="submit"
          className="rounded-md px-2 py-1 text-xs font-medium text-neutral-600 hover:bg-neutral-100 hover:text-neutral-950"
        >
          Sign out
        </button>
      </form>
    </div>
  );
}
