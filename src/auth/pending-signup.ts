/**
 * Sign-up in two steps: no account exists until the email is confirmed.
 *
 * 1. POST /api/auth/register checks the form and keeps it as a PendingSignup (not an account:
 *    it can't sign in and isn't listed anywhere), emails a 6-digit code, and gives the browser a
 *    random token in a cookie (only its hash is stored).
 * 2. POST /api/auth/verify-email with the right code turns it into a User (already verified)
 *    and deletes the pending sign-up.
 *
 * Codes work like the ones for accounts (email-verification.ts): only a hash is stored, a code
 * works for 30 minutes and allows 5 tries, and at most 4 are emailed per 15 minutes. A pending
 * sign-up that is never confirmed is deleted after 24 hours by the daily clean-up; signing up
 * again with the same email or phone number replaces it at once.
 */
import { randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { getPrisma } from "../db.js";
import { env } from "../env.js";
import type { PendingSignup } from "../generated/prisma/client.js";
import {
  MAX_VERIFY_ATTEMPTS,
  MAX_VERIFY_SENDS,
  newCode,
  sameText,
  VERIFY_CODE_TTL_MS,
  VERIFY_WINDOW_MS,
} from "./email-verification.js";
import { hashResetCode } from "./password-reset.js";
import {
  cookieOptions,
  hashToken,
  sessionUserSelect,
  toSessionUser,
  type SessionUser,
} from "./session.js";

/** The httpOnly cookie holding the pending sign-up's random token. */
export const SIGNUP_COOKIE = "dentivara_signup";

/** How long a sign-up waits for its code before it is deleted. */
export const PENDING_SIGNUP_TTL_MS = 24 * 60 * 60 * 1000;

export type SignupDetails = {
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
  phoneKey: string;
  passwordHash: string;
  termsVersion: string;
  /** Ticked the optional emails box (tips and updates). */
  marketingEmails?: boolean;
};

function setSignupCookie(res: Response, token: string, expiresAt: Date) {
  res.cookie(SIGNUP_COOKIE, token, { ...cookieOptions, expires: expiresAt });
}

export function clearSignupCookie(res: Response) {
  res.clearCookie(SIGNUP_COOKIE, cookieOptions);
}

/**
 * Keeps the sign-up until its code is entered, replacing any earlier pending sign-up with the
 * same email or phone number, and sets the browser's cookie. Returns the code to email.
 */
export async function startSignup(
  res: Response,
  details: SignupDetails,
  now = new Date(),
): Promise<string> {
  const prisma = getPrisma();
  const token = randomBytes(32).toString("base64url");
  const code = newCode();
  const expiresAt = new Date(now.getTime() + PENDING_SIGNUP_TTL_MS);
  const id = randomBytes(16).toString("hex");
  // The same sign-up sent twice at once (a double click): one after the other, so the second
  // replaces the first instead of failing on the unique email (it answered 500 before).
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`signup:${details.email}`}))`;
    await tx.pendingSignup.deleteMany({
      where: {
        OR: [{ email: details.email }, { phoneKey: details.phoneKey }],
      },
    });
    await tx.pendingSignup.create({
      data: {
        ...details,
        id,
        tokenHash: hashToken(token),
        codeHash: hashResetCode(id, code),
        codeExpiresAt: new Date(now.getTime() + VERIFY_CODE_TTL_MS),
        sendWindowStart: now,
        createdAt: now,
        expiresAt,
      },
    });
  });
  setSignupCookie(res, token, expiresAt);
  return code;
}

/** The pending sign-up of this browser (from its cookie), or null if there is none (any more). */
export async function pendingSignupFor(
  req: Request,
  now = new Date(),
): Promise<PendingSignup | null> {
  const token: unknown = req.cookies?.[SIGNUP_COOKIE];
  if (typeof token !== "string" || !token) return null;
  const row = await getPrisma().pendingSignup.findUnique({
    where: { tokenHash: hashToken(token) },
  });
  return row && row.expiresAt > now ? row : null;
}

/**
 * A new code for the pending sign-up (the earlier one stops working, and its tries start
 * again), or null past MAX_VERIFY_SENDS codes in VERIFY_WINDOW_MS.
 */
export async function newPendingCode(
  row: Pick<PendingSignup, "id" | "sends" | "sendWindowStart">,
  now = new Date(),
): Promise<string | null> {
  const windowOver =
    now.getTime() - row.sendWindowStart.getTime() >= VERIFY_WINDOW_MS;
  if (!windowOver && row.sends >= MAX_VERIFY_SENDS) return null;
  const code = newCode();
  await getPrisma().pendingSignup.update({
    where: { id: row.id },
    data: {
      codeHash: hashResetCode(row.id, code),
      codeExpiresAt: new Date(now.getTime() + VERIFY_CODE_TTL_MS),
      attempts: 0,
      ...(windowOver
        ? { sends: 1, sendWindowStart: now }
        : { sends: { increment: 1 } }),
    },
  });
  return code;
}

/**
 * A new browser token for a pending sign-up (when its owner logs in on another browser, or
 * after the cookie was lost), set as this browser's cookie.
 */
export async function reissueSignupCookie(
  res: Response,
  row: Pick<PendingSignup, "id" | "expiresAt">,
) {
  const token = randomBytes(32).toString("base64url");
  await getPrisma().pendingSignup.update({
    where: { id: row.id },
    data: { tokenHash: hashToken(token) },
  });
  setSignupCookie(res, token, row.expiresAt);
}

/**
 * Checks a code against the pending sign-up's current one: "emailed" when it matches, "master"
 * for the QA master code (MASTER_EMAIL_CODE, if set), false otherwise. Each check uses up one
 * of MAX_VERIFY_ATTEMPTS, counted in the database first so simultaneous guesses can't get past.
 */
export async function checkPendingCode(
  row: Pick<PendingSignup, "id" | "codeHash">,
  code: string,
  now = new Date(),
): Promise<"emailed" | "master" | false> {
  const { count } = await getPrisma().pendingSignup.updateMany({
    where: {
      id: row.id,
      codeExpiresAt: { gt: now },
      attempts: { lt: MAX_VERIFY_ATTEMPTS },
    },
    data: { attempts: { increment: 1 } },
  });
  if (count === 0) return false;
  if (sameText(hashResetCode(row.id, code), row.codeHash)) return "emailed";
  if (env.MASTER_EMAIL_CODE && sameText(code, env.MASTER_EMAIL_CODE)) {
    return "master";
  }
  return false;
}

/**
 * Makes the account from a confirmed sign-up (already verified) and deletes the pending
 * sign-up, in one transaction. Throws Prisma's P2002 if an account took the email or phone
 * number in the meantime.
 */
export async function completeSignup(
  row: PendingSignup,
  now = new Date(),
): Promise<SessionUser> {
  const prisma = getPrisma();
  const [created] = await prisma.$transaction([
    prisma.user.create({
      data: {
        email: row.email,
        firstName: row.firstName,
        lastName: row.lastName,
        phone: row.phone,
        phoneKey: row.phoneKey,
        passwordHash: row.passwordHash,
        termsVersion: row.termsVersion,
        // They agreed to the terms when they filled in the form.
        termsAcceptedAt: row.createdAt,
        marketingEmails: row.marketingEmails,
        marketingEmailsAt: row.marketingEmails ? row.createdAt : null,
        emailVerifiedAt: now,
        lastLoginAt: now,
      },
      select: sessionUserSelect,
    }),
    prisma.pendingSignup.delete({ where: { id: row.id } }),
  ]);
  return toSessionUser(created);
}

/** Deletes the pending sign-up of this browser, if any, and its cookie. */
export async function cancelSignup(req: Request, res: Response) {
  const token: unknown = req.cookies?.[SIGNUP_COOKIE];
  if (typeof token === "string" && token) {
    await getPrisma().pendingSignup.deleteMany({
      where: { tokenHash: hashToken(token) },
    });
  }
  clearSignupCookie(res);
}

/** Deletes pending sign-ups older than PENDING_SIGNUP_TTL_MS (the daily clean-up). */
export async function deleteExpiredPendingSignups(now = new Date()) {
  const { count } = await getPrisma().pendingSignup.deleteMany({
    where: { expiresAt: { lte: now } },
  });
  return count;
}
