export default function AuthSkeleton() {
  return (
    <div role="status" className="animate-pulse space-y-4 motion-reduce:animate-none" aria-busy="true" aria-label="Loading">
      <div className="h-6 w-32 rounded bg-slate-200" />
      <div className="h-9 rounded bg-slate-100" />
      <div className="h-9 rounded bg-slate-100" />
      <div className="h-9 rounded bg-slate-200" />
    </div>
  );
}
