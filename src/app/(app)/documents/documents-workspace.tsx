"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CollapseIcon, ExpandIcon } from "@/components/icons";
import { aboveRowLink, btn } from "@/components/ui";
import {
  DOCUMENT_TYPES,
  TypeGlyph,
  UploadStatus,
  formatFileSize,
  typesInWords,
  useFileUploads,
} from "@/components/file-uploads";
import { SearchBox } from "@/components/search-box";
import type { AttachmentRow } from "@/lib/attachments";
import { parseCsv } from "@/lib/csv";
import { formatDate } from "@/lib/dates";
import { decodeTextFile } from "@/lib/imports/values";
import { PdfView } from "./pdf-view";

// The Documents page: an upload box on top, then the list of files and a
// viewer side by side (the viewer twice the list's width). Uploading posts
// nothing; the API checks every rule (docs/files.md).

const box = "min-w-0 rounded-[10px] border border-slate-300 bg-white";
const boxHead = "flex min-h-[2.8125rem] items-center justify-between gap-3 border-b border-slate-200 px-4 py-1.5";

/** The most CSV rows the viewer draws; the rest is in the download. */
const CSV_ROWS_SHOWN = 1000;

export function DocumentsWorkspace({
  companyId,
  files,
  canWrite,
  storageReady,
}: {
  companyId: number;
  files: AttachmentRow[];
  canWrite: boolean;
  storageReady: boolean;
}) {
  const canUpload = canWrite && storageReady;
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const uploadHeading = useId();
  const listHeading = useId();
  const viewerHeading = useId();
  // Enlarged, the viewer covers the page (not the browser's full screen, which embedded browsers refuse);
  // Esc or the button brings it back.
  const [enlarged, setEnlarged] = useState(false);
  useEffect(() => {
    if (!enlarged) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setEnlarged(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [enlarged]);

  const {
    shown,
    pending,
    add,
    send,
    dismiss,
    remove,
    removing,
    removeErrors,
    dragging,
    dropHandlers,
    announcement,
    accept,
  } = useFileUploads({
    entityType: "company",
    entityId: companyId,
    files,
    types: DOCUMENT_TYPES,
    enabled: canUpload,
    onRemoved: (id) => setSelectedId((current) => (current === id ? null : current)),
  });

  const needle = query.trim().toLowerCase();
  const matching = needle ? shown.filter((f) => f.fileName.toLowerCase().includes(needle)) : shown;
  const selected = shown.find((f) => f.id === selectedId) ?? null;
  const typeWords = typesInWords(DOCUMENT_TYPES);

  const viewerBox = (
    <section
      aria-labelledby={viewerHeading}
      data-enlarged={enlarged || undefined}
      className={`${box} group/viewer flex flex-col ${
        enlarged ? "fixed inset-3 z-50 shadow-xl sm:inset-6" : "min-h-[60vh] lg:min-h-[70vh]"
      }`}
    >
      <div className={boxHead}>
        <h2 id={viewerHeading} className="min-w-0 truncate text-sm font-semibold text-slate-900">
          {selected ? selected.fileName : "Viewer"}
        </h2>
        {selected && (
          <button
            type="button"
            onClick={() => setEnlarged((on) => !on)}
            aria-label={enlarged ? "Shrink the viewer" : "Enlarge the viewer"}
            title={enlarged ? "Shrink (Esc)" : "Enlarge"}
            aria-expanded={enlarged}
            className="grid size-8 flex-none place-items-center rounded-md text-slate-600 hover:bg-slate-100 hover:text-slate-900 pointer-coarse:size-11"
          >
            {enlarged ? <CollapseIcon /> : <ExpandIcon />}
          </button>
        )}
      </div>
      {selected ? (
        <FileView key={selected.id} file={selected} />
      ) : (
        <div className="grid flex-1 place-items-center px-6 py-12 text-center">
          <div>
            <p className="text-sm font-medium text-slate-900">Nothing open</p>
            <p className="mt-1 text-[13px] text-slate-600">Choose a file from the list to view it here.</p>
          </div>
        </div>
      )}
    </section>
  );

  return (
    <div className="space-y-4">
      {/* Top: upload. Viewers can't upload, so they don't get the box. */}
      {canWrite && (
        <section aria-labelledby={uploadHeading} className={box} {...dropHandlers}>
          <h2 id={uploadHeading} className="sr-only">
            Upload documents
          </h2>
          {storageReady ? (
            <div className="p-3">
              <div
                className={`flex flex-col items-center gap-3 rounded-lg border border-dashed px-4 py-8 text-center transition-colors duration-150 motion-reduce:transition-none ${
                  dragging ? "border-slate-900 bg-slate-50" : "border-slate-300"
                }`}
              >
                <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" className="text-slate-400">
                  <path
                    d="M12 15V4m0 0-4 4m4-4 4 4M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <div>
                  <p className="text-sm font-medium text-slate-900">
                    <span className="pointer-coarse:hidden">
                      {dragging ? "Drop to upload" : "Drag files here to upload"}
                    </span>
                    <span className="hidden pointer-coarse:inline">Upload documents</span>
                  </p>
                  <p className="mt-1 text-[13px] text-slate-600">
                    {typeWords}, up to 10 MB each. Uploading posts nothing to the books.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => picker.current?.click()}
                  className={`${btn.secondary} pointer-fine:min-h-8 pointer-fine:px-3`}
                >
                  Choose files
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
              </div>
            </div>
          ) : (
            <p className="px-4 py-3 text-[13px] text-slate-600">
              File storage isn&apos;t set up yet, so nothing can be uploaded here.
            </p>
          )}
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        {/* Bottom 1: the list. */}
        <section aria-labelledby={listHeading} className={`${box} self-start`}>
          <div className={boxHead}>
            <h2 id={listHeading} className="text-sm font-semibold text-slate-900">
              Files
              {shown.length > 0 && (
                <span className="font-normal text-slate-500 tabular-nums">
                  {" "}
                  · {needle ? `${matching.length} of ${shown.length}` : shown.length}
                </span>
              )}
            </h2>
          </div>

          {shown.length > 0 && (
            <div className="border-b border-slate-200 px-4 py-2.5">
              <SearchBox
                placeholder="Search file names"
                label="Search file names"
                onValueChange={setQuery}
                className="w-full"
              />
            </div>
          )}

          {shown.length === 0 && pending.length === 0 && (
            <p className="px-4 py-6 text-center text-[13px] text-slate-600">
              No files yet.{canUpload && " Uploaded files show here."}
            </p>
          )}

          {needle && matching.length === 0 && (
            <p className="px-4 py-3 text-[13px] text-slate-600">No file names match &ldquo;{query.trim()}&rdquo;.</p>
          )}

          {matching.length + pending.length > 0 && (
            <ul className="max-h-[70vh] divide-y divide-slate-100 overflow-y-auto">
              {pending.map((u) => (
                <li key={`upload-${u.key}`} className="flex items-center gap-3 px-4 py-2.5">
                  <TypeGlyph mimeType={u.mimeType} />
                  <div className="min-w-0 flex-1">
                    <UploadStatus upload={u} onRetry={() => send(u)} onDismiss={() => dismiss(u.key)} />
                  </div>
                </li>
              ))}
              {matching.map((f) => {
                const isSelected = f.id === selectedId;
                return (
                  <li
                    key={f.id}
                    className={`relative flex items-center gap-3 px-4 py-2.5 ${
                      isSelected ? "bg-slate-100 shadow-[inset_3px_0_0_var(--color-slate-900)]" : "hover:bg-slate-50"
                    }`}
                  >
                    <TypeGlyph mimeType={f.mimeType} />
                    <div className="min-w-0 flex-1">
                      {/* The whole row selects the file; Download and Remove sit above that click area. */}
                      <button
                        type="button"
                        onClick={() => setSelectedId(f.id)}
                        aria-pressed={isSelected}
                        className="line-clamp-2 text-left text-sm font-medium text-slate-900 [overflow-wrap:anywhere] after:absolute after:inset-0"
                      >
                        {f.fileName}
                      </button>
                      <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                        {formatFileSize(f.fileSize)} · {formatDate(f.addedOn)}
                        {f.addedBy && ` · ${f.addedBy}`}
                      </p>
                      <div className={`${aboveRowLink} mt-0.5 flex gap-4`}>
                        <a
                          href={`/api/files/${f.id}/download`}
                          aria-label={`Download ${f.fileName}`}
                          className="inline-flex min-h-6 items-center text-xs font-medium text-slate-700 underline underline-offset-2 hover:text-slate-900"
                        >
                          Download
                        </a>
                        {canWrite && (
                          <button
                            type="button"
                            onClick={() => remove(f)}
                            disabled={removing === f.id}
                            aria-label={`Remove ${f.fileName}`}
                            className="inline-flex min-h-6 items-center text-xs font-medium text-slate-700 underline underline-offset-2 hover:text-slate-900 disabled:opacity-45"
                          >
                            {removing === f.id ? "Removing…" : "Remove"}
                          </button>
                        )}
                      </div>
                      {removeErrors[f.id] && (
                        <p role="alert" className="mt-1 text-xs text-red-700">
                          {removeErrors[f.id]}
                        </p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Bottom 2: the viewer, twice the list's width. Enlarged, it moves to the end of the page (a portal) so
            it covers the whole window, and an empty box keeps its place. */}
        {enlarged ? (
          <>
            <div className={`${box} min-h-[60vh] lg:min-h-[70vh]`} aria-hidden="true" />
            {createPortal(
              <>
                <div
                  aria-hidden="true"
                  onClick={() => setEnlarged(false)}
                  className="fixed inset-0 z-40 bg-slate-900/40"
                />
                {viewerBox}
              </>,
              document.body,
            )}
          </>
        ) : (
          viewerBox
        )}
      </div>

      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}

/** One file shown in the page: a PDF drawn by pdf.js (pdf-view.tsx), an image as is, a CSV as a table. */
function FileView({ file }: { file: AttachmentRow }) {
  const src = `/api/files/${file.id}/download?view=1`;
  if (file.mimeType === "application/pdf") {
    return <PdfView src={src} title={file.fileName} />;
  }
  if (file.mimeType === "image/png" || file.mimeType === "image/jpeg") {
    return (
      // Like the PDF view: the image fits the box's width at most and the box scrolls, so a tall image
      // (a long receipt, a screenshot) stays readable instead of shrinking to fit, or running off the
      // enlarged viewer with nothing to scroll.
      <div className="max-h-[70vh] min-h-0 flex-1 overflow-auto rounded-b-[10px] bg-slate-50 p-3 group-data-enlarged/viewer:max-h-none sm:p-4">
        {/* eslint-disable-next-line @next/next/no-img-element -- a short-lived storage link, not an optimisable asset */}
        <img src={src} alt={file.fileName} className="mx-auto block h-auto max-w-full" />
      </div>
    );
  }
  if (file.mimeType === "text/csv") return <CsvView src={src} />;
  return (
    <p className="px-4 py-3 text-[13px] text-slate-600">This file can&apos;t be shown here. Download it instead.</p>
  );
}

type CsvState = { status: "loading" } | { status: "failed" } | { status: "ready"; rows: string[][] };

function CsvView({ src }: { src: string }) {
  const [state, setState] = useState<CsvState>({ status: "loading" });

  useEffect(() => {
    let live = true;
    fetch(src)
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
        return res.arrayBuffer();
      })
      .then((bytes) => {
        // A trailing line end leaves one empty row; drop blank rows at the end only.
        const rows = parseCsv(decodeTextFile(bytes));
        while (rows.length > 0 && rows[rows.length - 1].every((c) => c === "")) rows.pop();
        if (live) setState({ status: "ready", rows });
      })
      .catch(() => live && setState({ status: "failed" }));
    return () => {
      live = false;
    };
  }, [src]);

  if (state.status === "loading") return <p className="px-4 py-3 text-[13px] text-slate-600">Opening the file…</p>;
  if (state.status === "failed") {
    return (
      <p className="px-4 py-3 text-[13px] text-red-700">This file couldn&apos;t be opened here. Download it instead.</p>
    );
  }
  const [head, ...body] = state.rows;
  if (!head) return <p className="px-4 py-3 text-[13px] text-slate-600">This file is empty.</p>;
  const width = Math.max(...state.rows.map((r) => r.length));
  const cells = (row: string[]) => Array.from({ length: width }, (_, i) => row[i] ?? "");
  const shownRows = body.slice(0, CSV_ROWS_SHOWN);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="max-h-[70vh] flex-1 overflow-auto group-data-enlarged/viewer:max-h-none">
        <table className="w-full text-[13px]">
          <thead className="sticky top-0 border-b border-slate-200 bg-white">
            <tr>
              <th className="w-10 px-3 py-2 text-right font-medium text-slate-400 tabular-nums">
                <span className="sr-only">Row</span>
              </th>
              {cells(head).map((c, i) => (
                <th key={i} className="px-3 py-2 text-left font-medium whitespace-nowrap text-slate-600">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {shownRows.map((row, r) => (
              <tr key={r}>
                <td className="px-3 py-2 text-right text-slate-400 tabular-nums">{r + 2}</td>
                {cells(row).map((c, i) => (
                  <td key={i} className="max-w-[24rem] truncate px-3 py-2 text-slate-900" title={c}>
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500 tabular-nums">
        {body.length > CSV_ROWS_SHOWN
          ? `Showing the first ${CSV_ROWS_SHOWN.toLocaleString()} of ${body.length.toLocaleString()} rows. Download the file to see them all.`
          : `${body.length.toLocaleString()} ${body.length === 1 ? "row" : "rows"} under the header row.`}
      </p>
    </div>
  );
}
