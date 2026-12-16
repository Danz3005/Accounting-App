import type { ReactNode } from "react";

/**
 * Fixed assets section. The modal slot shows "New asset" as a pop-up over the register when opened from it
 * (intercepted routes in @modal, like customers); opened directly, it is an ordinary page.
 */
export default function AssetsLayout({ children, modal }: { children: ReactNode; modal: ReactNode }) {
  return (
    <>
      {children}
      {modal}
    </>
  );
}
