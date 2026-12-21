import { createHash, randomBytes } from "node:crypto";
import type { CookieOptions, Request, Response } from "express";
import { getPrisma } from "../db.js";
import { env } from "../env.js";
import type { Plan, Role } from "../generated/prisma/client.js";
import { termsUpToDate } from "../legal/terms.js";
import { effectivePlan } from "../plans/access.js";

/** Name of the httpOnly cookie that holds the random session token. */
export const SESSION_COOKIE = "dentivara_session";

/** How long a login lasts before the user must sign in again. */
export const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

/** Admin and super admin logins last a working day, so a forgotten browser isn't left open. */
export const ADMIN_SESSION_DURATION_MS = 8 * 60 * 60 * 1000;

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  /** "user" for applicants; "admin" and "super_admin" can open the admin pages. */
  role: Role;
  /** False: an applicant who must agree to the updated terms before using the app. */
  termsUpToDate: boolean;
  /** False: an applicant who hasn't entered the code emailed at sign-up yet. */
  emailVerified: boolean;
  /** The plan in use ("free" once a paid plan has ended). */
  plan: Plan;
};

/** Fields to select for a SessionUser; turn the row into one with toSessionUser. */
export const sessionUserSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  role: true,
  suspendedAt: true,
  deletionRequestedAt: true,
  termsVersion: true,
  emailVerifiedAt: true,
  plan: true,
  planExpiresAt: true,
} as const;

/** "First Last" (or just one of them when the other is empty). */
export function displayName(user: { firstName: string; lastName: string }) {
  return [user.firstName, user.lastName].filter(Boolean).join(" ");
}

export function toSessionUser(user: {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  role: Role;
  termsVersion: string | null;
  emailVerifiedAt: Date | null;
  plan?: Plan;
  planExpiresAt?: Date | null;
}): SessionUser {
  return {
    id: user.id,
    name: displayName(user),
    email: user.email,
    role: user.role,
    termsUpToDate: termsUpToDate(user),
    // Staff accounts are made by a super admin, so only applicants verify their email.
    emailVerified: user.role !== "user" || user.emailVerifiedAt != null,
    plan: effectivePlan(user.plan ?? "free", user.planExpiresAt ?? null),
  };
}

export const cookieOptions: CookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/",
};

/** Only this hash is stored, so the database alone cannot be used to sign in. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** The session token sent by the browser, if any. */
export function sessionToken(req: Request): string | undefined {
  const value: unknown = req.cookies?.[SESSION_COOKIE];
  return typeof value === "string" && value ? value : undefined;
}

/** Creates a database session for the user and sets the session cookie on the response. */
export async function createSession(
  res: Response,
  userId: string,
  durationMs = SESSION_DURATION_MS,
) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + durationMs);

  await getPrisma().session.create({
    data: { tokenHash: hashToken(token), userId, expiresAt },
  });
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions, expires: expiresAt });
}

/** The user for a session token, or null when it is unknown or expired. */
export async function getSessionUser(
  token: string | undefined,
): Promise<SessionUser | null> {
  if (!token) return null;
  const session = await getPrisma().session.findUnique({
    where: { tokenHash: hashToken(token) },
    select: {
      expiresAt: true,
      user: { select: sessionUserSelect },
    },
  });
  if (!session || session.expiresAt.getTime() <= Date.now()) return null;
  // Suspending ends every session too; this covers one that was in flight.
  if (session.user.suspendedAt) return null;
  // Closing an account ends every session too; same for one in flight.
  if (session.user.deletionRequestedAt) return null;
  return toSessionUser(session.user);
}

/** Logs out: removes the session from the database and clears the cookie. */
export async function endSession(req: Request, res: Response) {
  const token = sessionToken(req);
  if (token) {
    await getPrisma().session.deleteMany({
      where: { tokenHash: hashToken(token) },
    });
  }
  res.clearCookie(SESSION_COOKIE, cookieOptions);
}
