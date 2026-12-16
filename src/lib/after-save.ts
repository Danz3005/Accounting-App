import { redirect, RedirectType } from "next/navigation";

/**
 * Where a save action goes next. From a full page: `page`. From a pop-up (the form sent from=modal):
 * `modalPage` (the list for drafts and contacts, the document once it is posted), replacing the
 * pop-up's history entry so Back doesn't reopen an empty form.
 */
export function afterSave(form: FormData, page: string, modalPage: string = page): never {
  if (form.get("from") === "modal") redirect(modalPage, RedirectType.replace);
  redirect(page);
}
