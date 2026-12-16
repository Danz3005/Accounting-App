import { cache } from "react";
import { shellContext } from "@/lib/context";
import { can, ROLE_LABELS } from "@/lib/auth/permissions";
import { NewMenu, UserMenuButton } from "@/components/top-bar";
import { Nav } from "@/components/nav";

/** One lookup per request, shared by the sidebar and the top bar. */
export const shell = cache(shellContext);

/** Company name under the logo. */
export async function CompanyName() {
  const { company } = await shell();
  if (!company) return null;
  return (
    <p className="truncate border-b border-slate-200 px-1.5 pb-3 text-sm font-medium text-slate-900" title={company.name}>
      {company.name}
    </p>
  );
}

/** Links for the company's enabled modules (Revaluation only once it uses a foreign currency). */
export async function CompanyNav() {
  const { features, multiCurrency } = await shell();
  return <Nav features={features} multiCurrency={multiCurrency} />;
}

/** "+ New" (not for viewers, who can't create anything) and the user menu; nothing when signed out. */
export async function TopBarActions() {
  const { user, company, role, features } = await shell();
  if (!user) return null;
  return (
    <>
      {company && can(role, "books.write") && <NewMenu features={features} />}
      <UserMenuButton name={user.name} email={user.email} role={role ? ROLE_LABELS[role] : null} />
    </>
  );
}

/**
 * Viewers see the books without the buttons and forms that change them
 * (pages hide those with `canWrite`); this says why.
 */
export async function ViewOnlyNotice() {
  const { role } = await shell();
  if (!role || can(role, "books.write")) return null;
  return (
    <div role="status" className="border-b border-slate-300 bg-slate-100 px-5 py-2.5 text-center text-sm text-slate-900 print:hidden">
      You have view-only access to these books: you can read and export everything.
    </div>
  );
}
