import Link from "next/link";
import { permissionDenied, ROLE_LABELS } from "@/lib/auth/permissions";
import { ledgerContext } from "@/lib/context";
import { btn } from "@/components/ui";

export const metadata = { title: "View-only access" };

/**
 * Where a page that only enters or changes something sends a role that can't
 * (`writeContext()`). No link leads here; it answers a typed or bookmarked address.
 */
export default async function ViewOnlyPage() {
  const { role, canWrite } = await ledgerContext();
  return (
    <div className="py-16 text-center">
      <h1 className="text-xl font-semibold">{canWrite ? "Nothing to see here" : "You have view-only access"}</h1>
      <p className="mx-auto mt-2 max-w-md text-sm text-neutral-500">
        {canWrite
          ? `Your role (${ROLE_LABELS[role]}) can enter and change transactions.`
          : `${permissionDenied(role, "books.write")} That page is for entering or changing something. An owner can change your role on the Members page.`}
      </p>
      <Link href="/" className={`${btn.secondary} mt-4`}>
        Back to dashboard
      </Link>
    </div>
  );
}
