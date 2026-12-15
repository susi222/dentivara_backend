import type { NextFunction, Request, Response } from "express";
import type { Role } from "../generated/prisma/client.js";
import { getSessionUser, sessionToken, type SessionUser } from "./session.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Locals {
      /** Set by requireAuth for the rest of the request. */
      user?: SessionUser;
    }
  }
}

/**
 * Verifies the session cookie against the database. Responds 401 when the user is not signed
 * in, and 403 { code: "email_unverified" } when they haven't verified their email yet;
 * otherwise stores the user in res.locals.user and continues.
 */
export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const user = await getSessionUser(sessionToken(req));
  if (!user) {
    res.status(401).json({ error: "Please sign in to continue." });
    return;
  }
  if (!user.emailVerified) {
    res.status(403).json({
      error: "Please verify your email address first.",
      code: "email_unverified",
    });
    return;
  }
  res.locals.user = user;
  next();
}

/**
 * Like requireAuth, but also lets in applicants who haven't verified their email: for the
 * routes they need to do that (who am I, enter the code, send a new code).
 */
export async function requireSignedIn(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const user = await getSessionUser(sessionToken(req));
  if (!user) {
    res.status(401).json({ error: "Please sign in to continue." });
    return;
  }
  res.locals.user = user;
  next();
}

/** The signed-in user's id; only valid in routes that run after requireAuth. */
export function signedInUserId(res: Response): string {
  const user = res.locals.user;
  if (!user) throw new Error("requireAuth must run before this route");
  return user.id;
}

/** Roles that can open the admin pages (the list of users and their profiles). */
export const ADMIN_ROLES: readonly Role[] = ["admin", "super_admin"];

/**
 * Lets the request through only for the given roles; responds 403 otherwise. Must run after
 * requireAuth.
 */
export function requireRole(...roles: Role[]) {
  return (_req: Request, res: Response, next: NextFunction) => {
    const user = res.locals.user;
    if (!user || !roles.includes(user.role)) {
      res.status(403).json({ error: "You don't have access to this page." });
      return;
    }
    next();
  };
}
