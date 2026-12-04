import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { registrationOpen, safeNext } from "@/lib/auth/constants";
import { getCurrentUser } from "@/lib/auth/session";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  await connection();
  const next = safeNext((await searchParams).next);
  if (await getCurrentUser()) redirect(next);
  return (
    <>
      <h1 className="text-lg font-semibold">Sign in</h1>
      <LoginForm next={next} />
      {registrationOpen() && (
        <p className="mt-6 text-center text-sm text-slate-500">
          No account?{" "}
          <Link href="/register" className="font-medium text-slate-900 underline">
            Create one
          </Link>
        </p>
      )}
    </>
  );
}
