import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getDefaultCompany } from "@/lib/ledger";
import { SetupForm } from "./setup-form";

export const metadata = { title: "Set up" };

export default async function SetupPage() {
  await connection();
  if (await getDefaultCompany(getDb())) redirect("/");
  return (
    <div className="mx-auto max-w-md py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Set up your company</h1>
      <p className="mt-1 text-sm text-slate-500">
        This creates a starter chart of accounts and monthly fiscal periods for two years. You can change accounts later.
      </p>
      <SetupForm defaultYear={new Date().getFullYear()} />
    </div>
  );
}
