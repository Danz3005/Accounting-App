"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type DragEvent } from "react";
import type { FileEntityType } from "@/db/schema";
import type { AttachmentRow } from "@/lib/attachments";

// The upload machinery shared by the Attachments card and the Documents page.
// Uploads go straight from the browser to file storage in three steps (ask for
// a link, send the file, confirm), as docs/files.md describes; the API
// re-checks every rule, so this only spares people a round trip for the
// obvious mistakes.

const MAX_BYTES = 10 * 1024 * 1024;

/** Every type the API takes, with the label shown on its glyph and the file extensions that mean it. */
export const FILE_TYPES = {
  "application/pdf": { label: "PDF", extensions: ["pdf"] },
  "image/png": { label: "PNG", extensions: ["png"] },
  "image/jpeg": { label: "JPG", extensions: ["jpg", "jpeg"] },
  "text/csv": { label: "CSV", extensions: ["csv"] },
} as const;
export type FileType = keyof typeof FILE_TYPES;

/** What a record's Attachments card takes; CSV only goes on the Documents page (the API refuses it elsewhere). */
export const RECORD_TYPES: FileType[] = ["application/pdf", "image/png", "image/jpeg"];
export const DOCUMENT_TYPES: FileType[] = ["application/pdf", "text/csv", "image/png", "image/jpeg"];

/** "PDF, PNG or JPEG". */
export function typesInWords(types: FileType[]): string {
  const names = types.map((t) => (t === "image/jpeg" ? "JPEG" : FILE_TYPES[t].label));
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

export interface Upload {
  key: number;
  file: File;
  mimeType: FileType | null;
  phase: "uploading" | "checking" | "done" | "failed";
  /** 0 to 1, while uploading. */
  progress: number;
  error?: string;
  /** Whether sending it again could help (not for a wrong type or size). */
  canRetry: boolean;
  /** Set once confirmed; the row goes when the refreshed list holds this file. */
  fileId?: number;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The file's type as the API takes it. Browsers don't agree on what to announce (a CSV is often
 * "application/vnd.ms-excel", some systems announce nothing), so an unknown type falls back to the extension.
 */
function typeOf(file: File, types: FileType[]): FileType | null {
  if ((types as string[]).includes(file.type)) return file.type as FileType;
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  return types.find((t) => (FILE_TYPES[t].extensions as readonly string[]).includes(extension)) ?? null;
}

function problemWith(file: File, mimeType: FileType | null, types: FileType[]): string | null {
  if (!mimeType) return `Only ${typesInWords(types)} files can be added here.`;
  if (file.size === 0) return "This file is empty.";
  if (file.size > MAX_BYTES) return `This file is ${formatFileSize(file.size)}. Files can be 10 MB at most.`;
  return null;
}

/**
 * The API said no. A 4xx (other than signed out or too many requests) is a
 * rule refusing this file, so sending it again would only fail the same way.
 */
class ApiRefusal extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }

  get worthRetrying() {
    return this.status >= 500 || this.status === 401 || this.status === 429;
  }
}

async function refusal(res: Response) {
  return new ApiRefusal(await errorOf(res), res.status);
}

/** The API's own message ({ error }), or a plain one. */
async function errorOf(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === "string") return body.error;
  } catch {
    // Not JSON: fall through.
  }
  if (res.status === 401) return "You've been signed out. Sign in again, then try again.";
  return "Something went wrong. Try again.";
}

function messageOf(err: unknown): string {
  // fetch() rejects with a TypeError when the request never got an answer.
  if (err instanceof TypeError) return "Couldn't reach Ledger. Check your connection and try again.";
  return err instanceof Error ? err.message : "Something went wrong. Try again.";
}

/** PUT to the storage link. XMLHttpRequest rather than fetch, which can't report upload progress. */
function sendToStorage(url: string, file: File, mimeType: string, onProgress: (share: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", mimeType);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error("File storage refused the upload. Try again."));
    xhr.onerror = () => reject(new Error("The file didn't reach file storage. Check your connection and try again."));
    xhr.send(file);
  });
}

/** A small page with the file's type on it: grayscale, so the label carries the type, not a colour. */
export function TypeGlyph({ mimeType }: { mimeType: string | null }) {
  const label = (mimeType && FILE_TYPES[mimeType as FileType]?.label) || "FILE";
  return (
    <svg viewBox="0 0 32 36" width="32" height="36" aria-hidden="true" focusable="false" className="flex-none select-none">
      <path
        d="M3.5 .5h18l10 10v22a3 3 0 0 1-3 3h-25a3 3 0 0 1-3-3v-29a3 3 0 0 1 3-3Z"
        className="fill-slate-50 stroke-slate-300"
      />
      <path d="M21.5 .5v7a3 3 0 0 0 3 3h7" className="fill-white stroke-slate-300" />
      <text x="16" y="27" textAnchor="middle" className="fill-slate-700 text-[8px] font-semibold tracking-[0.04em]">
        {label}
      </text>
    </svg>
  );
}

export const smallAction =
  "inline-flex min-h-6 items-center text-xs font-medium text-slate-900 underline underline-offset-2 hover:text-slate-600 disabled:opacity-45";

/** Progress, checking, or the refusal with Try again / Dismiss: the second half of an upload's row. */
export function UploadStatus({ upload, onRetry, onDismiss }: { upload: Upload; onRetry: () => void; onDismiss: () => void }) {
  const u = upload;
  const percent = Math.round(u.progress * 100);
  return (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <span className={`truncate text-sm ${u.phase === "failed" ? "text-slate-600" : "font-medium text-slate-900"}`}>
          {u.file.name}
        </span>
        {u.phase === "uploading" && <span className="flex-none text-xs text-slate-500 tabular-nums">{percent}%</span>}
      </div>
      {u.phase === "uploading" && (
        <div
          role="progressbar"
          aria-label={`Uploading ${u.file.name}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="mt-1.5 h-1 overflow-hidden rounded-full bg-slate-200"
        >
          <div
            className="h-full rounded-full bg-slate-800 transition-[width] duration-200 ease-out motion-reduce:transition-none"
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
      {u.phase === "checking" && <p className="mt-0.5 text-xs text-slate-500">Checking the file…</p>}
      {u.phase === "done" && <p className="mt-0.5 text-xs text-slate-500">Uploaded</p>}
      {u.phase === "failed" && (
        <>
          <p role="alert" className="mt-0.5 text-xs text-red-700">
            {u.error}
          </p>
          <div className="mt-0.5 flex gap-4">
            {u.canRetry && (
              <button type="button" onClick={onRetry} className={smallAction}>
                Try again
              </button>
            )}
            <button type="button" onClick={onDismiss} aria-label={`Dismiss ${u.file.name}`} className={smallAction}>
              Dismiss
            </button>
          </div>
        </>
      )}
    </>
  );
}

/**
 * Uploading to, and removing from, one record's files. `files` is the list the page was rendered with;
 * `pending` holds the uploads not yet in it (a finished one keeps its row until the refreshed list holds
 * the file, so nothing jumps). `dropHandlers` go on whatever element files may be dropped on.
 */
export function useFileUploads({
  entityType,
  entityId,
  files,
  types,
  enabled,
  onUploaded,
  onRemoved,
}: {
  entityType: FileEntityType;
  entityId: number;
  files: AttachmentRow[];
  types: FileType[];
  /** Whether this person may upload and storage is set up: without it nothing is sent and nothing can be dropped. */
  enabled: boolean;
  onUploaded?: (fileId: number) => void;
  onRemoved?: (fileId: number) => void;
}) {
  const router = useRouter();
  const nextKey = useRef(0);
  const dragDepth = useRef(0);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [removing, setRemoving] = useState<number | null>(null);
  const [removed, setRemoved] = useState<number[]>([]);
  const [removeErrors, setRemoveErrors] = useState<Record<number, string>>({});
  const [dragging, setDragging] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  const shown = files.filter((f) => !removed.includes(f.id));
  const listed = new Set(files.map((f) => f.id));
  const pending = uploads.filter((u) => u.fileId === undefined || !listed.has(u.fileId));

  function patch(key: number, change: Partial<Upload>) {
    setUploads((all) => all.map((u) => (u.key === key ? { ...u, ...change } : u)));
  }

  async function send(upload: Upload) {
    const { key, file, mimeType } = upload;
    if (!mimeType) return;
    patch(key, { phase: "uploading", progress: 0, error: undefined });
    try {
      const start = await fetch("/api/files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entityType, entityId, fileName: file.name, fileSize: file.size, mimeType }),
      });
      if (!start.ok) throw await refusal(start);
      const { id, uploadUrl } = (await start.json()) as { id: number; uploadUrl: string };
      await sendToStorage(uploadUrl, file, mimeType, (share) => patch(key, { progress: share }));
      patch(key, { phase: "checking", progress: 1 });
      const confirmed = await fetch(`/api/files/${id}/confirm`, { method: "POST" });
      if (!confirmed.ok) throw await refusal(confirmed);
      patch(key, { phase: "done", fileId: id });
      setAnnouncement(`Uploaded ${file.name}.`);
      onUploaded?.(id);
      router.refresh();
    } catch (err) {
      patch(key, { phase: "failed", canRetry: !(err instanceof ApiRefusal) || err.worthRetrying, error: messageOf(err) });
    }
  }

  function add(list: FileList) {
    const fresh: Upload[] = Array.from(list).map((file) => {
      const mimeType = typeOf(file, types);
      const problem = problemWith(file, mimeType, types);
      return {
        key: nextKey.current++,
        file,
        mimeType,
        phase: problem ? "failed" : "uploading",
        progress: 0,
        error: problem ?? undefined,
        canRetry: false,
      };
    });
    setUploads((all) => [...all, ...fresh]);
    for (const u of fresh) if (u.phase === "uploading") void send(u);
  }

  function dismiss(key: number) {
    setUploads((all) => all.filter((u) => u.key !== key));
  }

  async function remove(file: AttachmentRow) {
    if (!window.confirm(`Remove "${file.fileName}"? It will no longer be listed or downloadable. The audit log keeps a record.`)) {
      return;
    }
    setRemoving(file.id);
    setRemoveErrors((errors) => {
      const rest = { ...errors };
      delete rest[file.id];
      return rest;
    });
    try {
      const res = await fetch(`/api/files/${file.id}`, { method: "DELETE" });
      if (!res.ok) throw await refusal(res);
      setRemoved((ids) => [...ids, file.id]);
      setAnnouncement(`Removed ${file.fileName}.`);
      onRemoved?.(file.id);
      router.refresh();
    } catch (err) {
      setRemoveErrors((errors) => ({ ...errors, [file.id]: messageOf(err) }));
    } finally {
      setRemoving(null);
    }
  }

  // Only file drags count; dragging text or a link does nothing.
  const carriesFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");
  const dropHandlers = enabled
    ? {
        onDragEnter: (e: DragEvent) => {
          if (!carriesFiles(e)) return;
          e.preventDefault();
          dragDepth.current += 1;
          setDragging(true);
        },
        onDragOver: (e: DragEvent) => {
          if (!carriesFiles(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        },
        onDragLeave: (e: DragEvent) => {
          if (!carriesFiles(e)) return;
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDragging(false);
        },
        onDrop: (e: DragEvent) => {
          if (!carriesFiles(e)) return;
          e.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          if (e.dataTransfer.files.length > 0) add(e.dataTransfer.files);
        },
      }
    : {};

  const accept = types.flatMap((t) => [t, ...FILE_TYPES[t].extensions.map((x) => `.${x}`)]).join(",");

  return { shown, pending, add, send, dismiss, remove, removing, removeErrors, dragging, dropHandlers, announcement, accept };
}
