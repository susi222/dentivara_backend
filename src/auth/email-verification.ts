/**
 * Email verification at sign-up: a 6-digit code is emailed, and the applicant enters it before
 * they can use the app. Works like the password reset codes (password-reset.ts): only a hash of
 * the code is stored, a code works for 30 minutes and allows 5 tries, and asking for a new one
 * cancels the earlier codes. Accounts never verified are deleted after UNVERIFIED_ACCOUNT_DAYS,
 * which frees their email and phone number for a new sign-up.
 */
import { timingSafeEqual } from "node:crypto";
import { deleteAccount } from "../admin/queries.js";
import type { Role } from "../generated/prisma/client.js";
import { erasedPerson } from "../audit/privacy.js";
import { recordActivity } from "../audit/log.js";
import { getPrisma } from "../db.js";
import { env } from "../env.js";
import { type Email } from "../email/send.js";
import { hashResetCode, newResetCode } from "./password-reset.js";

/** How long a verification code works. */
export const VERIFY_CODE_TTL_MS = 30 * 60 * 1000;
/** Codes that may be entered for one emailed code (right or wrong) before it is cancelled. */
export const MAX_VERIFY_ATTEMPTS = 5;
/** Window for the sending limit below. */
export const VERIFY_WINDOW_MS = 15 * 60 * 1000;
/** Codes emailed to one account within the window (the sign-up email counts). */
export const MAX_VERIFY_SENDS = 4;
/** Accounts whose email is never verified are deleted after this many days. */
export const UNVERIFIED_ACCOUNT_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A new random code. The end-to-end tests run the backend with NODE_ENV=test and a fixed
 * TEST_EMAIL_CODE, since they can't read the emails; that setting is ignored anywhere else.
 */
export function newCode(): string {
  if (env.NODE_ENV === "test" && env.TEST_EMAIL_CODE)
    return env.TEST_EMAIL_CODE;
  return newResetCode();
}

/** Creates a code for the user (cancelling their earlier ones) and returns it, for the email. */
export async function createVerificationCode(
  userId: string,
  now = new Date(),
): Promise<string> {
  const code = newCode();
  const prisma = getPrisma();
  await prisma.$transaction([
    // Kept until the clean-up, so they still count towards the sending limit.
    prisma.emailVerificationCode.updateMany({
      where: { userId, expiresAt: { gt: now } },
      data: { expiresAt: now },
    }),
    prisma.emailVerificationCode.create({
      data: {
        codeHash: hashResetCode(userId, code),
        userId,
        expiresAt: new Date(now.getTime() + VERIFY_CODE_TTL_MS),
      },
    }),
  ]);
  return code;
}

/** Whether another code may be emailed: MAX_VERIFY_SENDS per account per 15 minutes. */
export async function verificationSendAllowed(
  userId: string,
  now = new Date(),
): Promise<boolean> {
  const sent = await getPrisma().emailVerificationCode.count({
    where: {
      userId,
      createdAt: { gte: new Date(now.getTime() - VERIFY_WINDOW_MS) },
    },
  });
  return sent < MAX_VERIFY_SENDS;
}

export function sameText(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Checks a code the user typed against their newest code: "emailed" when it matches, "master"
 * when it is the QA master code (MASTER_EMAIL_CODE, if set), false otherwise. Every check uses
 * up one of the code's MAX_VERIFY_ATTEMPTS (counted in the database before comparing, so
 * guesses sent at the same time can't get past the limit), the master code's included, so it
 * can't be guessed either. A wrong, expired or used-up code all return false.
 */
export async function checkVerificationCode(
  userId: string,
  code: string,
  now = new Date(),
): Promise<"emailed" | "master" | false> {
  const prisma = getPrisma();
  const row = await prisma.emailVerificationCode.findFirst({
    where: { userId, expiresAt: { gt: now } },
    orderBy: { createdAt: "desc" },
    select: { id: true, codeHash: true },
  });
  if (!row) return false;

  const { count } = await prisma.emailVerificationCode.updateMany({
    where: { id: row.id, attempts: { lt: MAX_VERIFY_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (count === 0) return false;

  if (sameText(hashResetCode(userId, code), row.codeHash)) return "emailed";
  if (env.MASTER_EMAIL_CODE && sameText(code, env.MASTER_EMAIL_CODE)) {
    return "master";
  }
  return false;
}

/**
 * Whether mail to this address can arrive. Domains reserved for examples and tests
 * (example.com, *.test, *.invalid, ...; RFC 2606) never receive mail: sending there would
 * only bounce back to our mailbox and use up the daily sending limit.
 */
export function canReceiveEmail(email: string): boolean {
  const domain = email.split("@").pop()?.toLowerCase() ?? "";
  return !(
    /^example\.(com|net|org)$/.test(domain) ||
    /(^|\.)(test|invalid|example|localhost)$/.test(domain)
  );
}

/** Marks the email as verified and removes the user's codes. */
export async function markEmailVerified(userId: string, now = new Date()) {
  const prisma = getPrisma();
  await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: { emailVerifiedAt: now },
    }),
    prisma.emailVerificationCode.deleteMany({ where: { userId } }),
  ]);
}

/** Deletes verification codes that have expired (used or replaced ones expire at once). */
export async function deleteExpiredVerificationCodes(now = new Date()) {
  const { count } = await getPrisma().emailVerificationCode.deleteMany({
    where: { expiresAt: { lt: now } },
  });
  return count;
}

/**
 * Deletes applicant accounts whose email was never verified within UNVERIFIED_ACCOUNT_DAYS of
 * signing up (the daily clean-up), with the same erasure as any other deletion. This frees the
 * email and phone number of an abandoned or mistyped sign-up. Returns how many were deleted.
 */
/** An applicant account whose email was never confirmed (and that isn't being closed). */
export function isUnconfirmed(account: {
  role: string;
  emailVerifiedAt: Date | null;
  deletionRequestedAt: Date | null;
}) {
  return (
    account.role === "user" &&
    account.emailVerifiedAt === null &&
    account.deletionRequestedAt === null
  );
}

/** Deletes an applicant account at once, recording it in the activity log anonymously. */
export async function eraseAccount(account: {
  id: string;
  email: string;
  role: Role;
}) {
  await deleteAccount(account);
  await recordActivity({
    action: "account_erased",
    actor: { ...erasedPerson(account.id), role: account.role },
  });
}

export async function deleteUnverifiedAccounts(now = new Date()) {
  const due = await getPrisma().user.findMany({
    where: {
      role: "user",
      emailVerifiedAt: null,
      createdAt: {
        lte: new Date(now.getTime() - UNVERIFIED_ACCOUNT_DAYS * DAY_MS),
      },
    },
    select: { id: true, email: true, role: true },
  });
  for (const account of due) await eraseAccount(account);
  return due.length;
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** The "Verify your email" email. */
export function verificationEmail(
  to: string,
  firstName: string,
  code: string,
): Email {
  const name = firstName.trim() || "there";
  return {
    to,
    subject: `${code} is your DentiVara verification code`,
    text: [
      `Hi ${name},`,
      "",
      "Welcome to DentiVara! To finish creating your account, enter this code on the verification page. It expires in 30 minutes:",
      "",
      `    ${code}`,
      "",
      "Never share this code with anyone. DentiVara will never ask you for it.",
      "If you didn't sign up for DentiVara, you can ignore this email: the account is removed automatically if it isn't verified.",
      "",
      "DentiVara",
    ].join("\n"),
    html: `<!doctype html>
<html><body style="margin:0;background:#f3f9fd;font-family:Arial,Helvetica,sans-serif;color:#0b1f33">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;padding:32px">
        <tr><td>
          <p style="margin:0 0 4px;font-size:20px;font-weight:bold;color:#0369a1">DentiVara</p>
          <h1 style="margin:16px 0 12px;font-size:22px">Verify your email</h1>
          <p style="margin:0 0 12px;line-height:1.5">Hi ${escapeHtml(name)},</p>
          <p style="margin:0 0 20px;line-height:1.5">Welcome to DentiVara! To finish creating your account, enter this code on the verification page. It expires in 30 minutes.</p>
          <p style="margin:0 0 24px;text-align:center"><span style="display:inline-block;background:#f0f9ff;color:#0b1f33;font-size:32px;font-weight:bold;letter-spacing:8px;padding:14px 24px;border-radius:12px;font-family:'Courier New',monospace">${escapeHtml(code)}</span></p>
          <p style="margin:0 0 8px;font-size:13px;color:#4a6680;line-height:1.5">Never share this code with anyone. DentiVara will never ask you for it.</p>
          <p style="margin:0;font-size:13px;color:#4a6680;line-height:1.5">If you didn't sign up for DentiVara, you can ignore this email: the account is removed automatically if it isn't verified.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`,
  };
}
