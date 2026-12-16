import type { AccountType } from "@/db/schema";
import { input, label } from "./ui";

export interface AccountOption {
  id: number;
  code: string;
  name: string;
  type: AccountType;
}

/** A labelled account picker for server-rendered and client forms. */
export function AccountSelect({
  name,
  title,
  accounts,
  defaultValue,
  help,
  required,
  emptyLabel = "Select an account…",
  disabled,
}: {
  name: string;
  title: string;
  accounts: AccountOption[];
  defaultValue?: number | null;
  help?: string;
  required?: boolean;
  emptyLabel?: string;
  disabled?: boolean;
}) {
  return (
    <div>
      <label className={label} htmlFor={name}>{title}</label>
      <select id={name} name={name} required={required} disabled={disabled} defaultValue={defaultValue ?? ""} className={input}>
        <option value="">{emptyLabel}</option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.code} · {a.name}
          </option>
        ))}
      </select>
      {help && <p className="mt-1 text-xs text-neutral-500">{help}</p>}
    </div>
  );
}
