import Link from "next/link";
import { can } from "@/lib/auth/permissions";
import { multiCurrencyContext } from "@/lib/context";
import { CURRENCIES, currencyContext, currencyLabel, currencyUsage, formatRate, listRates } from "@/lib/currency";
import { formatDate, todayIso } from "@/lib/dates";
import { listAccounts } from "@/lib/ledger";
import { Badge, Card, EmptyState, PageHeader, td, tdRight, th, thRight } from "@/components/ui";
import { SettingsTabs } from "../subnav";
import { AddCurrencyForm, DeleteRateButton, FxAccountsForm, RateForm, RemoveCurrencyButton } from "./currency-forms";

export const metadata = { title: "Currencies" };

export default async function CurrenciesPage() {
  const { db, companyId, role, company, canWrite } = await multiCurrencyContext();
  const [ctx, usage, rates, accounts] = await Promise.all([
    currencyContext(db, companyId),
    currencyUsage(db, companyId),
    listRates(db, companyId),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
  ]);
  // Which currencies the company uses and where exchange differences post: owners and accountants.
  const isOwner = can(role, "accounting.settings");
  const today = todayIso();
  const addable = Object.entries(CURRENCIES)
    .filter(([code]) => code !== ctx.base && !ctx.foreign.includes(code))
    .map(([code, name]) => ({ code, name }));
  const fxAccounts = accounts
    .filter((a) => (a.type === "income" || a.type === "expense") && !a.isControl)
    .map(({ id, code, name, type }) => ({ id, code, name, type }));
  // The rate in force today per currency: the first one on or before today (rates are newest first).
  const current = new Map<string, (typeof rates)[number]>();
  for (const r of rates) if (r.date <= today && !current.has(r.currency)) current.set(r.currency, r);
  const used = (code: string) => {
    const u = usage.get(code);
    if (!u) return "Not used yet";
    const parts = [
      u.customers ? `${u.customers} customer${u.customers === 1 ? "" : "s"}` : "",
      u.suppliers ? `${u.suppliers} supplier${u.suppliers === 1 ? "" : "s"}` : "",
      u.cashAccounts ? `${u.cashAccounts} cash account${u.cashAccounts === 1 ? "" : "s"}` : "",
    ].filter(Boolean);
    return parts.length ? parts.join(", ") : "Not used yet";
  };

  return (
    <>
      <PageHeader
        title="Currencies"
        subtitle={`The books are kept in ${company.baseCurrency}. Add the other currencies you invoice, buy or bank in.`}
      />
      <SettingsTabs current="/settings/currencies" role={role} />

      <div className="space-y-6">
        <Card>
          <div className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">Currencies</div>
          <table className="w-full">
            <thead className="border-b border-neutral-200">
              <tr>
                <th className={th}>Currency</th>
                <th className={thRight}>Rate today</th>
                <th className={th}>Used by</th>
                <th className={th}></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              <tr>
                <td className={`${td} font-medium text-neutral-900`}>
                  {currencyLabel(ctx.base)} <Badge tone="blue">Base</Badge>
                </td>
                <td className={`${tdRight} tabular-nums text-neutral-400`}>1.0000</td>
                <td className={td}>The ledger and every report</td>
                <td className={td}></td>
              </tr>
              {ctx.foreign.map((code) => {
                const rate = current.get(code);
                return (
                  <tr key={code}>
                    <td className={`${td} font-medium text-neutral-900`}>
                      {currencyLabel(code)}
                    </td>
                    <td className={`${tdRight} tabular-nums`}>
                      {rate ? formatRate(rate.rate) : <span className="text-amber-700">No rate yet</span>}
                    </td>
                    <td className={td}>{used(code)}</td>
                    <td className={`${td} text-right`}>{isOwner && !usage.has(code) && <RemoveCurrencyButton currency={code} />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="border-t border-neutral-200 px-4 py-4">
            {isOwner ? (
              <AddCurrencyForm options={addable} />
            ) : (
              <p className="text-sm text-neutral-500">Only owners and accountants can add or remove currencies.</p>
            )}
          </div>
        </Card>

        {ctx.foreign.length > 0 && (
          <>
            <Card>
              <div className="border-b border-neutral-200 px-4 py-3">
                <div className="text-sm font-semibold">Exchange rates</div>
                <p className="mt-1 text-sm text-neutral-500">
                  How many {ctx.base} one unit of the currency is worth. New documents propose the latest rate on or before
                  their date; documents already posted keep the rate they were booked at.
                </p>
              </div>
              {canWrite && (
                <div className="border-b border-neutral-200 px-4 py-4">
                  <RateForm currencies={ctx.foreign} baseCurrency={ctx.base} today={today} />
                </div>
              )}
              {rates.length === 0 ? (
                <EmptyState title="No rates yet">{canWrite && "Add a rate for each currency before posting documents in it."}</EmptyState>
              ) : (
                <table className="w-full">
                  <thead className="border-b border-neutral-200">
                    <tr>
                      <th className={th}>From date</th>
                      <th className={th}>Currency</th>
                      <th className={thRight}>{ctx.base} for 1 unit</th>
                      <th className={th}></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {rates.map((r) => (
                      <tr key={r.id}>
                        <td className={td}>{formatDate(r.date)}</td>
                        <td className={`${td} font-medium text-neutral-900`}>
                          {r.currency} {current.get(r.currency)?.id === r.id && <Badge tone="green">In force</Badge>}
                        </td>
                        <td className={`${tdRight} tabular-nums`}>{formatRate(r.rate)}</td>
                        <td className={`${td} text-right`}>
                          {canWrite && (
                            <DeleteRateButton rateId={r.id} what={`${r.currency} from ${formatDate(r.date)}`} />
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>

            <Card className="p-5">
              <h2 className="text-base font-semibold">Exchange accounts</h2>
              <p className="mb-4 mt-1 max-w-2xl text-sm text-neutral-600">
                Where exchange differences are posted. Unrealised differences come from a{" "}
                <Link href="/revaluation" className="underline">
                  revaluation
                </Link>{" "}
                of open foreign balances at a period end.
              </p>
              {isOwner ? (
                <FxAccountsForm
                  accounts={fxAccounts}
                  gainLossId={ctx.fxGainLossAccountId}
                  unrealisedId={ctx.fxUnrealisedAccountId}
                />
              ) : (
                <p className="text-sm text-neutral-500">Only owners and accountants can change these accounts.</p>
              )}
            </Card>
          </>
        )}
      </div>
    </>
  );
}
