import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { getPrisma } from "../db.js";
import { type Email } from "../email/send.js";
import { hashPassword } from "./password.js";

/** How long a reset code works. */
export const RESET_CODE_TTL_MS = 10 * 60 * 1000;
/** Codes that may be entered for one emailed code (right or wrong) before it is cancelled. */
export const MAX_CODE_ATTEMPTS = 5;
/** Window for the request limits below. */
export const RESET_WINDOW_MS = 15 * 60 * 1000;
/** Codes sent to one account within the window; more requests are quietly ignored. */
export const MAX_RESETS_PER_ACCOUNT = 3;
/** Codes requested from one IP address (any accounts) within the window. */
export const MAX_RESETS_PER_IP = 10;

/** A random 6-digit code, e.g. "048213". */
export function newResetCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

/**
 * The stored form of a code: a SHA-256 hash with the user's id, so the same code for two users
 * is stored differently and the table alone doesn't show any code.
 */
export function hashResetCode(userId: string, code: string): string {
  return createHash("sha256").update(`${userId}:${code}`).digest("hex");
}

/**
 * Creates a reset code for the user and returns it (for the email). The user's earlier codes
 * are expired (kept until the daily clean-up, so they still count towards the request limit),
 * so only the newest code works.
 */
export async function createResetCode(
  userId: string,
  requestIp: string | null,
  now = new Date(),
): Promise<string> {
  const code = newResetCode();
  const prisma = getPrisma();
  await prisma.$transaction([
    prisma.passwordResetToken.updateMany({
      where: { userId, expiresAt: { gt: now } },
      data: { expiresAt: now },
    }),
    prisma.passwordResetToken.create({
      data: {
        codeHash: hashResetCode(userId, code),
        userId,
        requestIp,
        expiresAt: new Date(now.getTime() + RESET_CODE_TTL_MS),
      },
    }),
  ]);
  return code;
}

/**
 * Whether another code may be sent: at most MAX_RESETS_PER_ACCOUNT for this account and
 * MAX_RESETS_PER_IP from this IP address in the last 15 minutes, counted from the codes made.
 * This stops anyone using the form to flood someone's inbox.
 */
export async function resetRequestAllowed(
  userId: string,
  requestIp: string | null,
  now = new Date(),
): Promise<boolean> {
  const since = new Date(now.getTime() - RESET_WINDOW_MS);
  const prisma = getPrisma();
  const [forAccount, fromIp] = await Promise.all([
    prisma.passwordResetToken.count({
      where: { userId, createdAt: { gte: since } },
    }),
    requestIp
      ? prisma.passwordResetToken.count({
          where: { requestIp, createdAt: { gte: since } },
        })
      : Promise.resolve(0),
  ]);
  return forAccount < MAX_RESETS_PER_ACCOUNT && fromIp < MAX_RESETS_PER_IP;
}

/** Deletes reset codes that have expired (used or replaced ones expire at once). */
export async function deleteExpiredResetTokens(now = new Date()) {
  const { count } = await getPrisma().passwordResetToken.deleteMany({
    where: { expiresAt: { lt: now } },
  });
  return count;
}

/**
 * Checks a code the user typed for the account with this email. Every check uses up one of the
 * code's MAX_CODE_ATTEMPTS (counted in the database before comparing, so guesses sent at the
 * same time can't get past the limit). Returns the user's id when the code is right, else null:
 * a wrong, expired, used-up or unknown code, an unknown email and a suspended account all look
 * the same.
 */
export async function checkResetCode(
  email: string,
  code: string,
  now = new Date(),
): Promise<string | null> {
  const prisma = getPrisma();
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, suspendedAt: true },
  });
  if (!user || user.suspendedAt) return null;

  const row = await prisma.passwordResetToken.findFirst({
    where: { userId: user.id, expiresAt: { gt: now } },
    orderBy: { createdAt: "desc" },
    select: { id: true, codeHash: true },
  });
  if (!row) return null;

  const { count } = await prisma.passwordResetToken.updateMany({
    where: { id: row.id, attempts: { lt: MAX_CODE_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (count === 0) return null;

  const given = Buffer.from(hashResetCode(user.id, code));
  const stored = Buffer.from(row.codeHash);
  const right =
    given.length === stored.length && timingSafeEqual(given, stored);
  return right ? user.id : null;
}

/**
 * Sets the new password, then deletes every reset code and every session of the user: the code
 * can't be used again and anyone signed in elsewhere (perhaps with the old password) is
 * signed out.
 */
export async function completeReset(userId: string, password: string) {
  const passwordHash = await hashPassword(password);
  const prisma = getPrisma();
  await prisma.$transaction([
    // A new password also unlocks an account locked by failed sign-ins.
    prisma.user.update({
      where: { id: userId },
      data: { passwordHash, signInLockedAt: null },
    }),
    prisma.passwordResetToken.deleteMany({ where: { userId } }),
    prisma.session.deleteMany({ where: { userId } }),
  ]);
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** The "Your password reset code" email. */
export function resetEmail(to: string, firstName: string, code: string): Email {
  const name = firstName.trim() || "there";
  return {
    to,
    subject: `${code} is your DentiVara password reset code`,
    text: [
      `Hi ${name},`,
      "",
      "We received a request to reset the password for your DentiVara account.",
      "Enter this code on the reset page. It expires in 10 minutes:",
      "",
      `    ${code}`,
      "",
      "Never share this code with anyone. DentiVara will never ask you for it.",
      "If you didn't ask for this, you can ignore this email: your password stays the same.",
      "",
      "DentiVara",
    ].join("\n"),
    html: `<!doctype html>
<html><body style="margin:0;background:#f4f8f7;font-family:Arial,Helvetica,sans-serif;color:#0b2420">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;padding:32px">
        <tr><td>
          <p style="margin:0 0 4px;font-size:20px;font-weight:bold;color:#0e5a50">DentiVara</p>
          <h1 style="margin:16px 0 12px;font-size:22px">Your password reset code</h1>
          <p style="margin:0 0 12px;line-height:1.5">Hi ${escapeHtml(name)},</p>
          <p style="margin:0 0 20px;line-height:1.5">We received a request to reset the password for your DentiVara account. Enter this code on the reset page. It expires in 10 minutes.</p>
          <p style="margin:0 0 24px;text-align:center"><span style="display:inline-block;background:#ebf6f2;color:#0b2420;font-size:32px;font-weight:bold;letter-spacing:8px;padding:14px 24px;border-radius:12px;font-family:'Courier New',monospace">${escapeHtml(code)}</span></p>
          <p style="margin:0 0 8px;font-size:13px;color:#4a5f5b;line-height:1.5">Never share this code with anyone. DentiVara will never ask you for it.</p>
          <p style="margin:0;font-size:13px;color:#4a5f5b;line-height:1.5">If you didn't ask for this, you can ignore this email: your password stays the same.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`,
  };
}

/** The "Your account has been locked" email, sent once when failed sign-ins lock an account. */
export function lockedEmail(to: string, firstName: string): Email {
  const name = firstName.trim() || "there";
  return {
    to,
    subject: "Your DentiVara account has been locked",
    text: [
      `Hi ${name},`,
      "",
      "Someone entered the wrong password for your DentiVara account too many times, so we've locked it to keep it safe.",
      "",
      'To unlock it, go to the DentiVara sign-in page, choose "Forgot password?" and set a new password with the code we email you.',
      "",
      "If this wasn't you, someone may be trying to get into your account. Resetting your password keeps them out. Your data is safe: nobody signed in.",
      "If you need help, reply to this email.",
      "",
      "DentiVara",
    ].join("\n"),
    html: `<!doctype html>
<html><body style="margin:0;background:#f4f8f7;font-family:Arial,Helvetica,sans-serif;color:#0b2420">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;padding:32px">
        <tr><td>
          <p style="margin:0 0 4px;font-size:20px;font-weight:bold;color:#0e5a50">DentiVara</p>
          <h1 style="margin:16px 0 12px;font-size:22px">Your account has been locked</h1>
          <p style="margin:0 0 12px;line-height:1.5">Hi ${escapeHtml(name)},</p>
          <p style="margin:0 0 12px;line-height:1.5">Someone entered the wrong password for your DentiVara account too many times, so we've locked it to keep it safe.</p>
          <p style="margin:0 0 12px;line-height:1.5"><strong>To unlock it</strong>, go to the DentiVara sign-in page, choose <strong>Forgot password?</strong> and set a new password with the code we email you.</p>
          <p style="margin:0 0 8px;font-size:13px;color:#4a5f5b;line-height:1.5">If this wasn't you, someone may be trying to get into your account. Resetting your password keeps them out. Your data is safe: nobody signed in.</p>
          <p style="margin:0;font-size:13px;color:#4a5f5b;line-height:1.5">If you need help, reply to this email.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`,
  };
}
