import Link from "next/link";
import { permissionDenied, ROLE_LABELS } from "@/lib/auth/permissions";
import { ledgerContext } from "@/lib/context";
import { btn } from "@/components/ui";

export const metadata = { title: "View-only access" };

/**
 * Where a page that only enters or changes something sends a role that can't
 * (`writeContext()`). No link leads here; it answers a typed or bookmarked address.
 * Laid out like the error page: one bordered card with the way back.
 */
export default async function ViewOnlyPage() {
  const { role, canWrite } = await ledgerContext();
  return (
    <div className="max-w-2xl rounded-[10px] border border-slate-300 bg-white p-6">
      <h1 className="text-lg font-semibold text-slate-900">{canWrite ? "Nothing to see here" : "You have view-only access"}</h1>
      <p className="mt-2 text-slate-700">
        {canWrite
          ? `Your role (${ROLE_LABELS[role]}) can enter and change transactions.`
          : `${permissionDenied(role, "books.write")} That page is for entering or changing something. An owner can change your role in Members.`}
      </p>
      <div className="mt-5 flex flex-wrap gap-2.5">
        <Link href="/" className={btn.secondary}>
          Back to dashboard
        </Link>
      </div>
    </div>
  );
}
