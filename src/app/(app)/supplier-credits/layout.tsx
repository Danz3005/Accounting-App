import type { ReactNode } from "react";

/**
 * Supplier credit notes section. The modal slot shows "New credit note" as a pop-up over the list when opened from it
 * (intercepted routes in @modal, like bills); opened directly, it is an ordinary page.
 */
export default function SupplierCreditsLayout({ children, modal }: { children: ReactNode; modal: ReactNode }) {
  return (
    <>
      {children}
      {modal}
    </>
  );
}
