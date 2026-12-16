import type { ReactNode } from "react";

/**
 * CreditNotes section. The modal slot shows "New credit note" as pop-ups over the list when opened from it
 * (intercepted routes in @modal, like invoices); opened directly, they are ordinary pages.
 */
export default function CreditNotesLayout({ children, modal }: { children: ReactNode; modal: ReactNode }) {
  return (
    <>
      {children}
      {modal}
    </>
  );
}
