"use client";

import { useActionState, useId, useState } from "react";
import { emailDocumentAction } from "@/app/actions/credits";
import type { EmailDocument } from "@/lib/invoicing/email";
import { FormError, submitWithoutReset } from "./action-form";
import { btn, input, label } from "./ui";

/**
 * Emails an issued invoice or credit note with its PDF attached. Opens from
 * a button; shows who it went to once sent.
 */
export function EmailForm({
  document,
  defaults,
  configured,
}: {
  document: EmailDocument;
  defaults: { to: string; subject: string; message: string };
  /** False when SMTP isn't set up: the form explains instead. */
  configured: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState(defaults.to);
  const [subject, setSubject] = useState(defaults.subject);
  const [message, setMessage] = useState(defaults.message);
  const [state, action, pending] = useActionState(emailDocumentAction.bind(null, document), null);

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => setOpen(true)} className={btn.secondary}>
          Email {document.type === "invoice" ? "invoice" : "credit note"}
        </button>
        {state?.ok && state.values?.sentTo && <p className="text-sm text-green-700">Sent to {state.values.sentTo}.</p>}
      </div>
    );
  }
  if (!configured) {
    return (
      <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        Email isn&apos;t set up. Add <code>SMTP_HOST</code> and <code>MAIL_FROM</code> (and the other SMTP settings) to{" "}
        <code>.env</code> and restart the app; see the README. You can download the PDF and send it yourself meanwhile.
        <button type="button" onClick={() => setOpen(false)} className={`${btn.ghost} ml-2`}>
          Close
        </button>
      </div>
    );
  }
  return (
    <form
      onSubmit={submitWithoutReset((form) => {
        action(form);
      })}
      className="space-y-3"
    >
      <FormError state={state} />
      {state?.ok && state.values?.sentTo && (
        <p role="status" className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">
          Sent to {state.values.sentTo}.
        </p>
      )}
      <div>
        <label className={label} htmlFor={`${id}-to`}>To</label>
        <input
          id={`${id}-to`}
          name="to"
          required
          maxLength={1300}
          value={to}
          onChange={(e) => setTo(e.target.value)}
          placeholder="name@example.com, another@example.com"
          className={input}
        />
        <p className="mt-1 text-xs text-neutral-500">Up to 5 addresses, separated by commas. Replies go to you.</p>
      </div>
      <div>
        <label className={label} htmlFor={`${id}-subject`}>Subject</label>
        <input
          id={`${id}-subject`}
          name="subject"
          required
          maxLength={200}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          className={input}
        />
      </div>
      <div>
        <label className={label} htmlFor={`${id}-message`}>Message</label>
        <textarea
          id={`${id}-message`}
          name="message"
          required
          rows={8}
          maxLength={5000}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          className={input}
        />
        <p className="mt-1 text-xs text-neutral-500">The PDF is attached.</p>
      </div>
      <div className="flex gap-2">
        <button type="submit" disabled={pending} className={btn.primary}>
          {pending ? "Sending…" : "Send"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className={btn.ghost}>
          Close
        </button>
      </div>
    </form>
  );
}
