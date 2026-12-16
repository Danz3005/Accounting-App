import type { ReactNode } from "react";

/**
 * Journal section. The modal slot shows "New journal entry" and "Import CSV" as pop-ups over the list when opened from it
 * (intercepted routes in @modal, like invoices); opened directly, they are ordinary pages.
 */
export default function JournalLayout({ children, modal }: { children: ReactNode; modal: ReactNode }) {
  return (
    <>
      {children}
      {modal}
    </>
  );
}
