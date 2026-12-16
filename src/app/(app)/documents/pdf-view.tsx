"use client";

import { useEffect, useRef, useState } from "react";

// A PDF drawn by pdf.js, page by page on canvases, instead of the browser's
// own PDF viewer (which comes with a dark toolbar and a dark background that
// can't be styled). pdf.js loads only when a PDF is opened.

/** The most pages drawn; the rest is in the download. */
const PAGES_SHOWN = 50;

type State = { status: "loading" } | { status: "failed" } | { status: "ready"; pages: number; total: number };

export function PdfView({ src, title }: { src: string; title: string }) {
  const holder = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let live = true;
    let destroy: (() => void) | null = null;
    let observer: ResizeObserver | null = null;

    (async () => {
      const pdfjs = await import("pdfjs-dist");
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
      const res = await fetch(src);
      if (!res.ok) throw new Error(String(res.status));
      const task = pdfjs.getDocument({
        data: new Uint8Array(await res.arrayBuffer()),
        enableXfa: false,
      });
      destroy = () => void task.destroy();
      const doc = await task.promise;
      if (!live) return;
      const count = Math.min(doc.numPages, PAGES_SHOWN);
      setState({ status: "ready", pages: count, total: doc.numPages });

      let drawn = 0;
      let drawing: Promise<void> = Promise.resolve();
      // Draws every page at the holder's width (sharp on high-density screens); again when the width changes.
      const draw = (width: number) => {
        const round = ++drawn;
        drawing = drawing.then(async () => {
          const box = holder.current;
          if (!box || !live || round !== drawn) return;
          const canvases = Array.from(box.querySelectorAll("canvas"));
          for (let n = 1; n <= count; n++) {
            if (!live || round !== drawn) return;
            const page = await doc.getPage(n);
            const base = page.getViewport({ scale: 1 });
            const scale = width / base.width;
            const ratio = window.devicePixelRatio || 1;
            const viewport = page.getViewport({ scale: scale * ratio });
            const canvas = canvases[n - 1];
            if (!canvas) return;
            canvas.width = Math.floor(viewport.width);
            canvas.height = Math.floor(viewport.height);
            canvas.style.width = `${Math.floor(viewport.width / ratio)}px`;
            canvas.style.height = `${Math.floor(viewport.height / ratio)}px`;
            await page.render({ canvas, viewport }).promise;
          }
        });
      };

      let timer: ReturnType<typeof setTimeout> | undefined;
      let lastWidth = 0;
      observer = new ResizeObserver(([entry]) => {
        const width = Math.floor(entry.contentRect.width);
        if (width <= 0 || width === lastWidth) return;
        lastWidth = width;
        clearTimeout(timer);
        timer = setTimeout(() => draw(width), lastWidth === 0 ? 0 : 120);
      });
      // Wait one frame so the canvases for the pages are in the page.
      requestAnimationFrame(() => holder.current && observer?.observe(holder.current));
    })().catch(() => live && setState({ status: "failed" }));

    return () => {
      live = false;
      observer?.disconnect();
      destroy?.();
    };
  }, [src]);

  return (
    <div className="min-h-0 flex-1 overflow-auto rounded-b-[10px] bg-slate-100 group-data-enlarged/viewer:max-h-none max-h-[70vh] p-3 sm:p-4">
      {state.status === "loading" && <p className="text-[13px] text-slate-600">Opening the file…</p>}
      {state.status === "failed" && (
        <p className="text-[13px] text-red-700">
          This file couldn&apos;t be opened here. Download it from the list instead.
        </p>
      )}
      {state.status === "ready" && (
        <div ref={holder} className="mx-auto max-w-[56rem] space-y-3" role="document" aria-label={title}>
          {Array.from({ length: state.pages }, (_, i) => (
            <canvas
              key={i}
              aria-label={`Page ${i + 1} of ${state.total}`}
              className="block bg-white shadow-sm ring-1 ring-slate-200"
            />
          ))}
          {state.total > state.pages && (
            <p className="text-center text-xs text-slate-500">
              Showing the first {state.pages} of {state.total} pages. Download the file to see them all.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
