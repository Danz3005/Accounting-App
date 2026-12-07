import nodemailer from "nodemailer";

// Outgoing mail over SMTP, configured in .env:
//   SMTP_HOST, SMTP_PORT (default 587), SMTP_SECURE ("true" for port 465),
//   SMTP_USER, SMTP_PASSWORD (optional), MAIL_FROM ("Ledger <billing@...>").
// In development, docker compose runs Mailpit on 127.0.0.1:1025 (web UI on
// :8025), which catches every message instead of delivering it.

export interface OutgoingMail {
  from: string;
  to: string[];
  replyTo?: string;
  subject: string;
  text: string;
  attachments: Array<{ filename: string; content: Buffer; contentType: string }>;
}

export interface Mailer {
  send(mail: OutgoingMail): Promise<{ messageId: string | null }>;
}

/** True when SMTP is set up (SMTP_HOST and MAIL_FROM). */
export function mailConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST?.trim() && process.env.MAIL_FROM?.trim());
}

export function mailFrom(): string {
  return process.env.MAIL_FROM?.trim() ?? "";
}

let override: Mailer | null = null;

/** Tests swap in a fake transport; pass null to restore SMTP. */
export function setMailerForTests(m: Mailer | null) {
  override = m;
}

/** True when mail can be sent: SMTP is set up (or a test transport is in place). */
export function mailAvailable(): boolean {
  return override !== null || mailConfigured();
}

let smtp: Mailer | null = null;

export function getMailer(): Mailer {
  if (override) return override;
  if (!mailConfigured()) throw new Error("Email is not set up (SMTP_HOST and MAIL_FROM).");
  if (!smtp) {
    const port = Number(process.env.SMTP_PORT ?? 587);
    const user = process.env.SMTP_USER?.trim();
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE === "true" || port === 465,
      auth: user ? { user, pass: process.env.SMTP_PASSWORD ?? "" } : undefined,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    });
    smtp = {
      async send(mail) {
        const info = await transport.sendMail({
          from: mail.from,
          to: mail.to,
          replyTo: mail.replyTo,
          subject: mail.subject,
          text: mail.text,
          attachments: mail.attachments,
        });
        return { messageId: info.messageId ?? null };
      },
    };
  }
  return smtp;
}

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

/** Splits "a@x.com, b@y.com" into addresses; returns the bad ones too. */
export function parseRecipients(text: string): { valid: string[]; invalid: string[] } {
  const parts = text
    .split(/[,;\s]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const valid = [...new Set(parts.filter((p) => EMAIL_RE.test(p) && p.length <= 254).map((p) => p.toLowerCase()))];
  return { valid, invalid: parts.filter((p) => !EMAIL_RE.test(p) || p.length > 254) };
}
