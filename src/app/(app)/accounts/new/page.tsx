import { ledgerContext } from "@/lib/context";
import { listAccounts } from "@/lib/ledger";
import { PageHeader } from "@/components/ui";
import { NewAccountForm } from "./new-account-form";

export const metadata = { title: "New account" };

export default async function NewAccountPage() {
  const { db, companyId } = await ledgerContext();
  const headers = (await listAccounts(db, companyId)).filter((a) => !a.isPostable && a.isActive);
  return (
    <>
      <PageHeader back={{ href: "/accounts", label: "Chart of accounts" }} title="New account" />
      <NewAccountForm headers={headers.map(({ id, code, name, type }) => ({ id, code, name, type }))} />
    </>
  );
}
