export default function Loading() {
  return (
    <div className="motion-safe:animate-pulse space-y-4" aria-busy="true" aria-label="Loading">
      <div className="h-7 w-48 rounded bg-neutral-100" />
      <div className="h-4 w-72 rounded bg-neutral-100" />
      <div className="h-64 rounded-lg bg-neutral-100/70" />
    </div>
  );
}
