import type { ReactNode } from "react";

/**
 * Bills section. The modal slot shows "New bill", "Import CSV" and "Bill settings" as pop-ups over the list when opened from it
 * (intercepted routes in @modal, like invoices); opened directly, they are ordinary pages.
 */
export default function BillsLayout({ children, modal }: { children: ReactNode; modal: ReactNode }) {
  return (
    <>
      {children}
      {modal}
    </>
  );
}
