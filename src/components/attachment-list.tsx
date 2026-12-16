"use client";

import { useId, useRef } from "react";
import type { FileEntityType } from "@/db/schema";
import type { AttachmentRow } from "@/lib/attachments";
import { formatDate } from "@/lib/dates";
import { RECORD_TYPES, TypeGlyph, UploadStatus, formatFileSize, useFileUploads } from "./file-uploads";
import { btn } from "./ui";

// The Attachments card on a record's page. The upload machinery is shared with the Documents page
// (file-uploads.tsx).

/** What people usually attach to each kind of record, for the empty card. */
const PURPOSE: Record<FileEntityType, string> = {
  journal_entry: "Receipts and other evidence for this entry.",
  invoice: "Purchase orders and other papers behind this invoice.",
  credit_note: "Papers that support this credit note.",
  bill: "The supplier's invoice, receipts or delivery notes.",
  customer: "Contracts and other papers for this customer.",
  supplier: "Contracts and other papers for this supplier.",
  company: "Past invoices, receipts, statements and other papers kept with the books.",
};

/** "a posted bill", "an issued invoice". */
function withArticle(phrase: string) {
  return `${/^[aeiou]/i.test(phrase) ? "an" : "a"} ${phrase}`;
}

export function AttachmentList({
  entityType,
  entityId,
  files,
  canWrite,
  storageReady,
  lockedAs,
  title = "Attachments",
  className = "",
}: {
  entityType: FileEntityType;
  entityId: number;
  files: AttachmentRow[];
  canWrite: boolean;
  storageReady: boolean;
  /** "posted bill" once the record is posted, issued or void: its files can no longer be removed. */
  lockedAs: string | null;
  title?: string;
  className?: string;
}) {
  const headingId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const canAttach = canWrite && storageReady;
  const canRemove = canWrite && lockedAs === null;
  const { shown, pending, add, send, dismiss, remove, removing, removeErrors, dragging, dropHandlers, announcement, accept } =
    useFileUploads({ entityType, entityId, files, types: RECORD_TYPES, enabled: canAttach });
  const empty = shown.length === 0 && pending.length === 0;

  const lockNote = canWrite && lockedAs !== null && shown.length > 0;
  const typeNote = canAttach && !empty;

  return (
    <section
      aria-labelledby={headingId}
      className={`relative min-w-0 rounded-[10px] border border-slate-300 bg-white print:hidden ${className}`}
      {...dropHandlers}
    >
      <div className="flex min-h-[2.8125rem] items-center justify-between gap-3 border-b border-slate-200 px-4 py-1.5">
        <h2 id={headingId} className="text-sm font-semibold text-slate-900">
          {title}
          {shown.length > 0 && (
            <span className="font-normal text-slate-500 tabular-nums">
              {" "}
              · {shown.length}
            </span>
          )}
        </h2>
        {canAttach && (
          <>
            <button
              type="button"
              onClick={() => picker.current?.click()}
              className={`${btn.secondary} pointer-fine:min-h-8 pointer-fine:px-3`}
            >
              Attach file
            </button>
            <input
              ref={picker}
              type="file"
              multiple
              accept={accept}
              hidden
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) add(e.target.files);
                // Cleared, so choosing the same file again (after a failed upload) still fires.
                e.target.value = "";
              }}
            />
          </>
        )}
      </div>

      {canWrite && !storageReady && (
        <p className="px-4 py-3 text-[13px] text-slate-600">
          File storage isn&apos;t set up yet, so nothing can be attached here.
        </p>
      )}

      {empty && canAttach && (
        <div className="p-3">
          <div className="rounded-lg border border-dashed border-slate-300 px-4 py-6 text-center">
            <p className="text-sm font-medium text-slate-900">No files yet</p>
            <p className="mx-auto mt-1 max-w-[52ch] text-[13px] text-balance text-slate-600">{PURPOSE[entityType]}</p>
            {/* Touch screens can't drag files in, so they are only told about the button. */}
            <p className="mx-auto mt-0.5 max-w-[52ch] text-xs text-balance text-slate-500">
              <span className="pointer-coarse:hidden">Drop PDF, PNG or JPEG files here, or use Attach file.</span>
              <span className="hidden pointer-coarse:inline">Use Attach file to add PDF, PNG or JPEG files.</span> Up to 10
              MB each.
            </p>
          </div>
        </div>
      )}

      {shown.length + pending.length > 0 && (
        <ul className="divide-y divide-slate-100">
          {shown.map((f) => (
            <li key={f.id} className="flex items-center gap-3 px-4 py-2.5">
              <TypeGlyph mimeType={f.mimeType} />
              <div className="min-w-0 flex-1">
                <a
                  href={`/api/files/${f.id}/download`}
                  title={`Download ${f.fileName}`}
                  className="line-clamp-2 text-sm font-medium text-slate-900 underline-offset-2 [overflow-wrap:anywhere] hover:underline"
                >
                  {f.fileName}
                </a>
                <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                  {formatFileSize(f.fileSize)} · {formatDate(f.addedOn)}
                  {f.addedBy && ` · ${f.addedBy}`}
                </p>
                {removeErrors[f.id] && (
                  <p role="alert" className="mt-1 text-xs text-red-700">
                    {removeErrors[f.id]}
                  </p>
                )}
              </div>
              {canRemove && (
                <button
                  type="button"
                  onClick={() => remove(f)}
                  disabled={removing === f.id}
                  aria-label={`Remove ${f.fileName}`}
                  className={`${btn.ghost} flex-none pointer-fine:min-h-8 disabled:opacity-45`}
                >
                  {removing === f.id ? "Removing…" : "Remove"}
                </button>
              )}
            </li>
          ))}
          {pending.map((u) => (
            <li key={`upload-${u.key}`} className="flex items-center gap-3 px-4 py-2.5">
              <TypeGlyph mimeType={u.mimeType} />
              <div className="min-w-0 flex-1">
                <UploadStatus upload={u} onRetry={() => send(u)} onDismiss={() => dismiss(u.key)} />
              </div>
            </li>
          ))}
        </ul>
      )}

      {(lockNote || typeNote) && (
        <div className="space-y-1 border-t border-slate-100 px-4 py-2.5 text-xs text-slate-500">
          {lockNote && (
            <p>
              Files on {withArticle(lockedAs!)} stay with it as evidence, so they can&apos;t be removed.
              {canAttach && " You can still attach more."}
            </p>
          )}
          {typeNote && (
            <p>
              PDF, PNG or JPEG, up to 10 MB each.
              <span className="pointer-coarse:hidden"> You can also drop files on this box.</span>
            </p>
          )}
        </div>
      )}

      {dragging && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-[10px] border-2 border-dashed border-slate-900 bg-white/90 text-sm font-medium text-slate-900 transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none"
        >
          Drop to attach
        </div>
      )}

      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </section>
  );
}
