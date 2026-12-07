import { input, label } from "./ui";

/** What a customer, supplier or bank account form needs to offer a currency. */
export interface CurrencyChoice {
  base: string;
  foreign: string[];
  /** The currency can't change any more (they have documents); why, for the help text. */
  locked?: string;
}

/**
 * The currency of a customer, supplier or bank account. Rendered only for
 * companies that use a foreign currency. A locked field is not submitted, so
 * the saved currency stays as it is.
 */
export function CurrencyField({
  choice,
  defaultValue,
  help,
}: {
  choice: CurrencyChoice | undefined;
  /** The saved currency; null or blank = the base currency. */
  defaultValue?: string | null;
  help: string;
}) {
  if (!choice || (choice.foreign.length === 0 && !defaultValue)) return null;
  const locked = Boolean(choice.locked);
  return (
    <div>
      <label className={label} htmlFor="currency">Currency</label>
      <select
        id="currency"
        name={locked ? undefined : "currency"}
        disabled={locked}
        defaultValue={defaultValue || choice.base}
        className={`${input} sm:max-w-xs`}
      >
        <option value={choice.base}>{choice.base} (base currency)</option>
        {choice.foreign.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
      <p className="mt-1 text-xs text-slate-500">{choice.locked ?? help}</p>
    </div>
  );
}
