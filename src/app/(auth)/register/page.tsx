import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { registrationOpen } from "@/lib/auth/constants";
import { PASSWORD_MIN } from "@/lib/auth/password";
import { getCurrentUser } from "@/lib/auth/session";
import { RegisterForm } from "./register-form";

export const metadata = { title: "Create account" };

export default async function RegisterPage() {
  await connection();
  if (await getCurrentUser()) redirect("/");
  return (
    <>
      <h1 className="text-lg font-semibold">Create your account</h1>
      {registrationOpen() ? (
        <RegisterForm passwordMin={PASSWORD_MIN} />
      ) : (
        <p className="mt-3 text-sm text-neutral-600">Registration is closed. Ask an owner of your company for access.</p>
      )}
      <p className="mt-6 text-center text-sm text-neutral-500">
        Already have an account?{" "}
        <Link href="/login" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
          Sign in
        </Link>
      </p>
    </>
  );
}
