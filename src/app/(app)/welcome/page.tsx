import Link from "next/link";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { countCompanies, getMembership } from "@/lib/auth/members";
import { requireUser } from "@/lib/auth/session";
import { btn, Card } from "@/components/ui";

export const metadata = { title: "Welcome" };

/** For signed-in users who do not belong to any company yet. */
export default async function WelcomePage() {
  await connection();
  const user = await requireUser();
  const db = getDb();
  if (await getMembership(db, user.id)) redirect("/");
  if ((await countCompanies(db)) === 0) redirect("/setup");

  return (
    <div className="mx-auto max-w-lg py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Welcome, {user.name}</h1>
      <Card className="mt-6 p-5 text-sm text-neutral-700">
        <p>You don&apos;t have access to any company&apos;s books yet.</p>
        <p className="mt-2">
          Ask an owner to add you on their <span className="font-medium">Members</span> page, using your email{" "}
          <span className="font-medium">{user.email}</span>. Then reload this page.
        </p>
        <p className="mt-4 text-neutral-500">Or start separate books for your own company:</p>
        <Link href="/setup" className={`${btn.secondary} mt-2`}>
          Set up a new company
        </Link>
      </Card>
    </div>
  );
}
