import { Badge, Card } from "./ui";
import { formatDateTime } from "@/lib/dates";

interface EmailLogRow {
  id: number;
  toAddresses: string;
  subject: string;
  status: "sent" | "failed";
  error: string | null;
  createdAt: Date;
  sentByName: string | null;
}

/** Every email attempt for a document, newest first. */
export function EmailHistory({ emails }: { emails: EmailLogRow[] }) {
  if (emails.length === 0) return null;
  return (
    <Card className="mt-6 print:hidden">
      <h2 className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">Sent</h2>
      <ul className="divide-y divide-neutral-100">
        {emails.map((e) => (
          <li key={e.id} className="px-4 py-2.5 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              {e.status === "sent" ? <Badge tone="green">Sent</Badge> : <Badge tone="red">Failed</Badge>}
              <span className="text-neutral-900">{e.toAddresses}</span>
              <span className="text-neutral-500">
                · {formatDateTime(e.createdAt)}
                {e.sentByName && ` by ${e.sentByName}`}
              </span>
            </div>
            <div className="mt-0.5 text-xs text-neutral-500">{e.subject}</div>
            {e.error && <div className="mt-0.5 text-xs text-red-700">{e.error}</div>}
          </li>
        ))}
      </ul>
    </Card>
  );
}
