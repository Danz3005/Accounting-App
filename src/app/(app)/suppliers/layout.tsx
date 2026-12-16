import type { ReactNode } from "react";

/**
 * Suppliers section. The modal slot shows "New supplier" and "Import CSV" as pop-ups over the list when opened from it
 * (intercepted routes in @modal, like invoices); opened directly, they are ordinary pages.
 */
export default function SuppliersLayout({ children, modal }: { children: ReactNode; modal: ReactNode }) {
  return (
    <>
      {children}
      {modal}
    </>
  );
}
