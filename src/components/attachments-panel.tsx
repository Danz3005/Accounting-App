"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { FileEntityType } from "@/db/schema";
import { formatDate } from "@/lib/dates";
import { btn, Card, input as inputClass } from "./ui";

export interface AttachmentRow {
  id: number;
  fileName: string;
  fileSize: number;
  mimeType: string;
  uploadedAt: string;
  uploadedByName: string | null;
}

// The same limits the server checks (src/lib/files); checked here first only
// so a wrong file is refused before anything is sent.
const ALLOWED_TYPES = ["application/pdf", "image/png", "image/jpeg"];
const MAX_SIZE = 10 * 1024 * 1024;

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function errorOf(res: Response, fallback: string): Promise<string> {
  try {
    const body = await res.json();
    if (typeof body?.error === "string") return body.error;
  } catch {
    // not JSON
  }
  return fallback;
}

/** Upload one file: ask for a link, send the bytes to storage, confirm (docs/files.md). */
async function uploadFile(file: File, entityType: FileEntityType, entityId: number): Promise<void> {
  const start = await fetch("/api/files", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entityType, entityId, fileName: file.name, fileSize: file.size, mimeType: file.type }),
  });
  if (!start.ok) throw new Error(await errorOf(start, "The upload could not be started."));
  const { id, uploadUrl } = (await start.json()) as { id: number; uploadUrl: string };

  let put: Response;
  try {
    put = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
  } catch {
    throw new Error("File storage could not be reached. Is it running?");
  }
  if (!put.ok) throw new Error("The upload to storage failed.");

  const done = await fetch(`/api/files/${id}/confirm`, { method: "POST" });
  if (!done.ok) throw new Error(await errorOf(done, "The upload could not be confirmed."));
}

export function AttachmentsPanel({
  entityType,
  entityId,
  files,
  locked,
  readOnly,
  available,
  title = "Attachments",
  emptyText = "No files attached.",
  searchable = false,
  className = "",
}: {
  title?: string;
  emptyText?: string;
  /** Show a box that filters the list by file name. */
  searchable?: boolean;
  entityType: FileEntityType;
  entityId: number;
  files: AttachmentRow[];
  /** The record is posted or issued: its files stay, more can be added. */
  locked: boolean;
  /** A viewer: list and download only. */
  readOnly: boolean;
  /** File storage is set up in .env. */
  available: boolean;
  className?: string;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = needle ? files.filter((f) => f.fileName.toLowerCase().includes(needle)) : files;

  async function upload(list: FileList | null) {
    const chosen = [...(list ?? [])];
    if (input.current) input.current.value = "";
    if (chosen.length === 0) return;
    setError(null);
    for (const file of chosen) {
      if (!ALLOWED_TYPES.includes(file.type)) {
        setError(`${file.name}: only PDF, PNG or JPEG files can be uploaded.`);
        return;
      }
      if (file.size > MAX_SIZE) {
        setError(`${file.name}: files can be 10MB at most.`);
        return;
      }
    }
    try {
      for (const [i, file] of chosen.entries()) {
        setBusy(chosen.length > 1 ? `Uploading ${i + 1} of ${chosen.length}…` : "Uploading…");
        try {
          await uploadFile(file, entityType, entityId);
        } catch (err) {
          throw new Error(`${file.name}: ${err instanceof Error ? err.message : "the upload failed."}`);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "The upload failed.");
    } finally {
      setBusy(null);
      router.refresh();
    }
  }

  async function remove(file: AttachmentRow) {
    if (!window.confirm(`Remove ${file.fileName}? It is no longer listed or downloadable.`)) return;
    setError(null);
    setBusy("Removing…");
    try {
      const res = await fetch(`/api/files/${file.id}`, { method: "DELETE" });
      if (!res.ok) setError(await errorOf(res, "The file could not be removed."));
    } catch {
      setError("The file could not be removed.");
    } finally {
      setBusy(null);
      router.refresh();
    }
  }

  const canUpload = !readOnly && available;

  return (
    <Card className={`print:hidden ${className}`}>
      <h2 className="flex items-center justify-between gap-3 border-b border-neutral-200 px-4 py-3 text-sm font-semibold">
        {title}
        {canUpload && (
          <>
            <input
              ref={input}
              type="file"
              multiple
              accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg"
              className="hidden"
              aria-label="Choose files to attach"
              onChange={(e) => upload(e.target.files)}
            />
            <button type="button" className={btn.secondary} disabled={busy !== null} onClick={() => input.current?.click()}>
              {busy ?? "Attach files"}
            </button>
          </>
        )}
      </h2>
      {error && (
        <div role="alert" className="border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">
          {error}
        </div>
      )}
      {searchable && files.length > 0 && (
        <div className="border-b border-neutral-200 px-4 py-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search file names"
            aria-label="Search file names"
            className={inputClass}
          />
        </div>
      )}
      {files.length === 0 ? (
        <p className="px-4 py-3 text-sm text-neutral-500">
          {emptyText}
          {canUpload && " PDF, PNG or JPEG, up to 10 MB each."}
        </p>
      ) : shown.length === 0 ? (
        <p className="px-4 py-3 text-sm text-neutral-500">No file names match &ldquo;{query.trim()}&rdquo;.</p>
      ) : (
        <ul className="divide-y divide-neutral-100">
          {shown.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
              <a href={`/api/files/${f.id}/download`} className="min-w-0 break-all font-medium text-navy-800 hover:underline">
                {f.fileName}
              </a>
              <span className="text-xs text-neutral-500">
                {formatSize(f.fileSize)} · {formatDate(f.uploadedAt.slice(0, 10))}
                {f.uploadedByName && ` by ${f.uploadedByName}`}
              </span>
              {!readOnly && !locked && (
                <button
                  type="button"
                  className="ml-auto text-xs text-neutral-500 hover:text-red-700 hover:underline disabled:opacity-50"
                  disabled={busy !== null}
                  onClick={() => remove(f)}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && !available && (
        <p className="border-t border-neutral-100 px-4 py-2 text-xs text-neutral-500">
          File storage isn&apos;t set up, so files can&apos;t be uploaded. See docs/files.md.
        </p>
      )}
      {!readOnly && locked && files.length > 0 && (
        <p className="border-t border-neutral-100 px-4 py-2 text-xs text-neutral-500">
          These files support a posted or issued record, so they stay. You can still attach more.
        </p>
      )}
    </Card>
  );
}
