import Link from "next/link";

export default function NotFound() {
  return (
    <div className="py-16 text-center">
      <h1 className="text-xl font-semibold">Not found</h1>
      <p className="mt-2 text-sm text-neutral-500">There is no page or record at this address. The link may be wrong, or the record was never created.</p>
      <Link href="/" className="mt-4 inline-block text-sm font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
        Back to dashboard
      </Link>
    </div>
  );
}
