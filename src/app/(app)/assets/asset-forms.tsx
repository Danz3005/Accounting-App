"use client";

import Link from "next/link";
import { useActionState, useId } from "react";
import {
  deleteAssetAction,
  disposeAssetAction,
  postDepreciationRunAction,
  restoreAssetAction,
  saveAssetAction,
  saveAssetClassAction,
  voidDepreciationRunAction,
} from "@/app/actions/assets";
import { ActionButton, FormError } from "@/components/action-form";
import { FormButtons, ModalCancel, ModalFromField, OutsideModal } from "@/components/route-modal";
import { btn, input, label } from "@/components/ui";

export interface AccountOption {
  id: number;
  code: string;
  name: string;
}

export interface AssetClassFormValues {
  id: number;
  name: string;
  /** Without needless zeros, e.g. "20". */
  rate: string;
  assetAccountId: number;
  accumulatedAccountId: number;
  expenseAccountId: number;
  isActive: boolean;
  /** One of its assets was depreciated: the rate and accounts can't change. */
  depreciated: boolean;
}

function AccountSelect({
  id,
  name,
  options,
  value,
  locked,
}: {
  id: string;
  name: string;
  options: AccountOption[];
  value: string;
  locked?: boolean;
}) {
  return (
    <>
      <select
        id={id}
        name={locked ? undefined : name}
        required
        disabled={locked}
        defaultValue={value}
        className={`${input} ${locked ? "bg-neutral-50 text-neutral-500" : ""}`}
      >
        <option value="">Choose…</option>
        {options.map((a) => (
          <option key={a.id} value={a.id}>
            {a.code} · {a.name}
          </option>
        ))}
      </select>
      {/* A disabled select is not submitted, so the fixed account goes along hidden. */}
      {locked && <input type="hidden" name={name} value={value} />}
    </>
  );
}

/** Adds an asset class, or edits the one given. */
export function AssetClassForm({
  editing,
  assetAccounts,
  expenseAccounts,
}: {
  editing?: AssetClassFormValues;
  assetAccounts: AccountOption[];
  expenseAccounts: AccountOption[];
}) {
  const [state, action, pending] = useActionState(saveAssetClassAction.bind(null, editing?.id ?? null), null);
  const v = state?.values ?? {};
  const id = editing ? `asset-class-${editing.id}` : "asset-class-new";
  const locked = editing?.depreciated;
  const pick = (key: "assetAccountId" | "accumulatedAccountId" | "expenseAccountId") => v[key] ?? String(editing?.[key] ?? "");
  return (
    // The key puts back what was typed when the action fails (React resets the form after an action).
    <form key={JSON.stringify(state?.values ?? null)} action={action} className="space-y-3">
      <FormError state={state} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div>
          <label className={label} htmlFor={`${id}-name`}>Class name</label>
          <input
            id={`${id}-name`}
            name="name"
            required
            maxLength={120}
            placeholder="Office equipment"
            defaultValue={v.name ?? editing?.name ?? ""}
            className={input}
          />
        </div>
        <div>
          <label className={label} htmlFor={`${id}-rate`}>Rate % per year</label>
          <input
            id={`${id}-rate`}
            name="rate"
            inputMode="decimal"
            required
            placeholder="20"
            // A read-only field is still submitted, so the rate stays as it is.
            readOnly={locked}
            defaultValue={v.rate ?? editing?.rate ?? ""}
            className={`${input} text-right tabular-nums ${locked ? "bg-neutral-50 text-neutral-500" : ""}`}
          />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label className={label} htmlFor={`${id}-asset`}>Asset account (cost)</label>
          <AccountSelect id={`${id}-asset`} name="assetAccountId" options={assetAccounts} value={pick("assetAccountId")} locked={locked} />
        </div>
        <div>
          <label className={label} htmlFor={`${id}-accumulated`}>Accumulated depreciation</label>
          <AccountSelect
            id={`${id}-accumulated`}
            name="accumulatedAccountId"
            options={assetAccounts}
            value={pick("accumulatedAccountId")}
            locked={locked}
          />
        </div>
        <div>
          <label className={label} htmlFor={`${id}-expense`}>Depreciation expense</label>
          <AccountSelect id={`${id}-expense`} name="expenseAccountId" options={expenseAccounts} value={pick("expenseAccountId")} locked={locked} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {editing && (
          <label className="flex items-center gap-2 text-sm text-neutral-700">
            <input
              type="checkbox"
              name="isActive"
              defaultChecked={v.isActive === undefined ? editing.isActive : v.isActive === "on"}
            />{" "}
            Active
          </label>
        )}
        <button type="submit" disabled={pending} className={btn.primary}>
          {pending ? "Saving…" : editing ? "Save" : "Add asset class"}
        </button>
        {editing && (
          <Link href="/assets/classes" className={btn.ghost}>
            Cancel
          </Link>
        )}
      </div>
      {locked ? (
        <p className="text-xs text-neutral-500">
          Assets of this class have been depreciated, so its rate and accounts are fixed. For new terms, add a new class and
          deactivate this one.
        </p>
      ) : (
        !editing && (
          <p className="text-xs text-neutral-500">
            A rate of 20% writes an asset off over five years, in equal monthly amounts. Use 0% for assets that are not
            depreciated, such as land.
          </p>
        )
      )}
    </form>
  );
}

export interface AssetFormValues {
  classId: string;
  name: string;
  reference: string;
  acquiredDate: string;
  cost: string;
  depreciationStartDate: string;
  openingAccumulated: string;
  notes: string;
}

/** New asset (assetId null) or edit. Once depreciated, only the name, reference and notes can change. */
export function AssetForm({
  assetId = null,
  initial,
  classes,
  termsLocked = false,
  currency,
}: {
  assetId?: number | null;
  initial?: Partial<AssetFormValues>;
  classes: Array<{ id: number; name: string; rate: string }>;
  termsLocked?: boolean;
  currency: string;
}) {
  const [state, action, pending] = useActionState(saveAssetAction.bind(null, assetId), null);
  // After a failed submit React resets the form; put the typed values back.
  const v = { ...initial, ...state?.values };
  const fixed = termsLocked ? "bg-neutral-50 text-neutral-500" : "";
  return (
    <form
      key={JSON.stringify(state?.values ?? null)}
      action={action}
      className="max-w-2xl space-y-4 rounded-[10px] border border-slate-300 bg-white p-4"
    >
      <ModalFromField />
      <FormError state={state} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="name">Name</label>
          <input id="name" name="name" required maxLength={200} defaultValue={v.name ?? ""} className={input} autoFocus />
        </div>
        <div>
          <label className={label} htmlFor="reference">Tag or serial number</label>
          <input id="reference" name="reference" maxLength={100} defaultValue={v.reference ?? ""} className={input} />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="classId">Asset class</label>
          {termsLocked ? (
            <>
              <select id="classId" disabled defaultValue={v.classId ?? ""} className={`${input} ${fixed}`}>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.rate}% a year)
                  </option>
                ))}
              </select>
              <input type="hidden" name="classId" value={v.classId ?? ""} />
            </>
          ) : (
            <select id="classId" name="classId" required defaultValue={v.classId ?? ""} className={input}>
              <option value="">Choose…</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.rate}% a year)
                </option>
              ))}
            </select>
          )}
        </div>
        <div>
          <label className={label} htmlFor="cost">Cost ({currency})</label>
          <input
            id="cost"
            name="cost"
            inputMode="decimal"
            required
            readOnly={termsLocked}
            defaultValue={v.cost ?? ""}
            className={`${input} text-right tabular-nums ${fixed}`}
          />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="acquiredDate">Date bought</label>
          <input
            id="acquiredDate"
            name="acquiredDate"
            type="date"
            required
            readOnly={termsLocked}
            defaultValue={v.acquiredDate ?? ""}
            className={`${input} ${fixed}`}
          />
        </div>
      </div>
      <details className="rounded-[10px] border border-slate-300 px-4 py-3" open={Boolean(Number(v.openingAccumulated ?? 0)) || undefined}>
        <summary className="cursor-pointer text-sm font-medium text-slate-700">Brought over from another system</summary>
        <p className="mt-2 text-xs text-slate-500">
          For an asset that was already partly depreciated elsewhere. Leave both blank for one bought new: it is depreciated
          from the month it was bought.
        </p>
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className={label} htmlFor="openingAccumulated">Depreciation already charged ({currency})</label>
            <input
              id="openingAccumulated"
              name="openingAccumulated"
              inputMode="decimal"
              readOnly={termsLocked}
              defaultValue={v.openingAccumulated ?? ""}
              className={`${input} text-right tabular-nums ${fixed}`}
            />
          </div>
          <div>
            <label className={label} htmlFor="depreciationStartDate">Depreciate here from</label>
            <input
              id="depreciationStartDate"
              name="depreciationStartDate"
              type="date"
              readOnly={termsLocked}
              defaultValue={v.depreciationStartDate ?? ""}
              className={`${input} ${fixed}`}
            />
          </div>
        </div>
      </details>
      <div>
        <label className={label} htmlFor="notes">Notes</label>
        <textarea id="notes" name="notes" rows={2} maxLength={1000} defaultValue={v.notes ?? ""} className={input} />
      </div>
      {termsLocked && (
        <p className="text-xs text-neutral-500">
          This asset has been depreciated, so its class, cost and dates are fixed. Void the depreciation runs that charged it
          to change them.
        </p>
      )}
      <FormButtons>
        <ModalCancel className={btn.secondary} />
        <button type="submit" disabled={pending} className={btn.primary}>
          {pending ? "Saving…" : assetId ? "Save" : "Add asset"}
        </button>
        <OutsideModal>
          <Link href={assetId ? `/assets/${assetId}` : "/assets"} className={btn.secondary}>
            Cancel
          </Link>
        </OutsideModal>
      </FormButtons>
    </form>
  );
}

/** A disposal date and a button. */
export function DisposeAssetForm({ assetId, defaultDate }: { assetId: number; defaultDate: string }) {
  const id = useId();
  const [state, action, pending] = useActionState(disposeAssetAction.bind(null, assetId), null);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm("Mark this asset as disposed of? It leaves the register and is no longer depreciated.")) e.preventDefault();
      }}
      className="mt-3 space-y-3"
    >
      <FormError state={state} />
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className={label} htmlFor={`${id}-date`}>Disposal date</label>
          <input id={`${id}-date`} name="date" type="date" defaultValue={defaultDate} required className={input} />
        </div>
        <button type="submit" disabled={pending} className={btn.danger}>
          {pending ? "Saving…" : "Mark as disposed of"}
        </button>
      </div>
    </form>
  );
}

export function RestoreAssetButton({ assetId }: { assetId: number }) {
  return (
    <ActionButton action={restoreAssetAction.bind(null, assetId)} confirm="Put this asset back in the register?" pendingLabel="Saving…">
      Undo disposal
    </ActionButton>
  );
}

export function DeleteAssetButton({ assetId, name }: { assetId: number; name: string }) {
  return (
    <ActionButton
      action={deleteAssetAction.bind(null, assetId)}
      variant="danger"
      confirm={`Delete ${name}? Use this only for an asset entered by mistake.`}
      pendingLabel="Deleting…"
    >
      Delete
    </ActionButton>
  );
}

/** Posts the depreciation previewed up to `date`. */
export function PostDepreciationForm({ date, disabled }: { date: string; disabled: boolean }) {
  const [state, action, pending] = useActionState(postDepreciationRunAction, null);
  return (
    <form action={action} className="space-y-3">
      <FormError state={state} />
      <input type="hidden" name="date" value={date} />
      <div className="max-w-xl">
        <label className={label} htmlFor="notes">Notes</label>
        <input id="notes" name="notes" maxLength={1000} placeholder="Optional" className={input} />
      </div>
      <button type="submit" disabled={pending || disabled} className={btn.primary}>
        {pending ? "Posting…" : "Post depreciation"}
      </button>
    </form>
  );
}

export function VoidDepreciationRunButton({ runId, label: name }: { runId: number; label: string }) {
  return (
    <ActionButton
      action={voidDepreciationRunAction.bind(null, runId)}
      variant="danger"
      confirm={`Void ${name}? Its journal entry is reversed on the same date, and the next run charges these months again.`}
      pendingLabel="Voiding…"
    >
      Void run
    </ActionButton>
  );
}
