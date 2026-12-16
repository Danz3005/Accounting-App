export default function AuthSkeleton() {
  return (
    <div className="motion-safe:animate-pulse space-y-4" aria-busy="true" aria-label="Loading">
      <div className="h-6 w-32 rounded bg-neutral-100" />
      <div className="h-9 rounded bg-neutral-100" />
      <div className="h-9 rounded bg-neutral-100" />
      <div className="h-9 rounded bg-neutral-100" />
    </div>
  );
}
