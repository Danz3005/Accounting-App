// Suspense boundary for the dashboard: the same blocks as the page (header,
// checks, balances, books summary, year so far, recent entries), so nothing
// jumps when it arrives. Nested routes have their own loading.tsx.
export default function Loading() {
  const block = "rounded-[10px] bg-slate-200/70";
  return (
    <div role="status" className="animate-pulse motion-reduce:animate-none">
      <span className="sr-only">Loading dashboard…</span>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-2">
          <div className="h-7 w-48 rounded bg-slate-200" />
          <div className="h-4 w-80 max-w-full rounded bg-slate-200" />
        </div>
        <div className="flex gap-2.5">
          <div className="h-11 w-36 rounded-lg bg-slate-200" />
          <div className="h-11 w-32 rounded-lg bg-slate-200" />
        </div>
      </div>
      <div className="mb-7 flex gap-2">
        <div className="h-9 w-44 rounded-full bg-slate-200" />
        <div className="h-9 w-36 rounded-full bg-slate-200" />
      </div>
      <div className="mb-3 h-5 w-36 rounded bg-slate-200" />
      <div className="mb-3 grid grid-cols-2 gap-3">
        <div className={`h-28 ${block}`} />
        <div className={`h-28 ${block}`} />
      </div>
      <div className={`mb-7 h-20 ${block}`} />
      <div className="mb-3 h-5 w-36 rounded bg-slate-200" />
      <div className={`mb-7 h-20 ${block}`} />
      <div className={`h-72 ${block}`} />
    </div>
  );
}
