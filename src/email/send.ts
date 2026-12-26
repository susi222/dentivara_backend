import nodemailer from "nodemailer";
import { env } from "../env.js";

export type Email = {
  to: string;
  subject: string;
  /** Plain-text body: always sent, and what clients without HTML show. */
  text: string;
  html: string;
  /** Extra headers, e.g. List-Unsubscribe on the optional emails. */
  headers?: Record<string, string>;
};

/**
 * Sends an email with the provider chosen by EMAIL_PROVIDER: "smtp" (e.g. Gmail with an App
 * Password, for now) or "resend" (once a domain is verified). Switching providers is a change of
 * environment variables only.
 *
 * With no provider set, nothing is sent: outside production the email is printed in the server
 * console so the flow can be tried locally; in production a warning is logged (never the email,
 * which may hold a reset code). Throws if the provider rejects the email.
 */
export async function sendEmail(email: Email): Promise<void> {
  if (env.EMAIL_PROVIDER === "smtp") return sendWithSmtp(email);
  if (env.EMAIL_PROVIDER === "resend") return sendWithResend(email);

  if (env.NODE_ENV === "production") {
    // Not even the subject: for a password reset it holds the code.
    console.warn("Email not sent: EMAIL_PROVIDER is not set.");
    return;
  }
  console.log(
    `\n--- Email (not sent: EMAIL_PROVIDER is not set) ---\nTo: ${email.to}\nSubject: ${email.subject}\n\n${email.text}\n---\n`,
  );
}

function from(): string {
  if (!env.EMAIL_FROM) throw new Error("EMAIL_FROM is not set.");
  return env.EMAIL_FROM;
}

let transporter: nodemailer.Transporter | undefined;

async function sendWithSmtp(email: Email) {
  if (!env.SMTP_HOST || !env.SMTP_USER || !env.SMTP_PASS) {
    throw new Error("SMTP_HOST, SMTP_USER and SMTP_PASS must be set.");
  }
  transporter ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    // Port 465 is TLS from the start; 587 upgrades with STARTTLS.
    secure: env.SMTP_PORT === 465,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
  });
  await transporter.sendMail({ from: from(), ...email });
}

async function sendWithResend(email: Email) {
  if (!env.RESEND_API_KEY) throw new Error("RESEND_API_KEY is not set.");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from: from(), ...email }),
  });
  if (!res.ok) {
    throw new Error(
      `Resend refused the email (${res.status}): ${await res.text()}`,
    );
  }
}
