import type { ReactNode } from "react";

/**
 * Invoices section. The modal slot shows "New invoice", "Import CSV" and
 * "Invoice settings" as pop-ups over the list when opened from it (intercepted
 * routes in @modal); opened directly, they are ordinary pages.
 */
export default function InvoicesLayout({ children, modal }: { children: ReactNode; modal: ReactNode }) {
  return (
    <>
      {children}
      {modal}
    </>
  );
}
