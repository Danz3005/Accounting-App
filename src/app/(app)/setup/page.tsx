import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getMembership } from "@/lib/auth/members";
import { requireUser } from "@/lib/auth/session";
import { SetupForm } from "./setup-form";

export const metadata = { title: "Set up" };

export default async function SetupPage() {
  await connection();
  const user = await requireUser();
  if (await getMembership(getDb(), user.id)) redirect("/");
  return (
    <div className="mx-auto max-w-md py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Set up your company</h1>
      <p className="mt-1 text-sm text-neutral-500">
        You will be its owner. This creates a starter chart of accounts and monthly fiscal periods for two years.
      </p>
      <SetupForm defaultYear={new Date().getFullYear()} />
    </div>
  );
}
