import { PAYMENT_METHODS, type PaymentMethod } from "@/db/schema";
import type { ListTab } from "@/components/list-page";

/**
 * Customer and supplier lists of the same kind share one page with two tabs. Each tab keeps its own
 * URL (/payments and /supplier-payments...), so links, exports and the sidebar keep working.
 */
const pair = (a: { href: string; label: string }, b: { href: string; label: string }) => (active: string) =>
  [a, b].map((t): ListTab => ({ ...t, active: t.href === active }));

export const paymentTabs = pair({ href: "/payments", label: "Received" }, { href: "/supplier-payments", label: "Made" });
export const refundTabs = pair({ href: "/refunds", label: "Given" }, { href: "/supplier-refunds", label: "Received" });
export const creditNoteTabs = pair(
  { href: "/credit-notes", label: "Customer" },
  { href: "/supplier-credits", label: "Supplier" },
);

/** The `method` filter from a list's query string ("all" when missing or unknown). */
export function readMethod(value: unknown): PaymentMethod | "all" {
  return typeof value === "string" && (PAYMENT_METHODS as readonly string[]).includes(value) ? (value as PaymentMethod) : "all";
}
