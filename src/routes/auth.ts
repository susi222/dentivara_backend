import { Router } from "express";
import { z } from "zod";
import { cancelDeletion, deletionDate } from "../account/deletion.js";
import { clientIp, recordActivity } from "../audit/log.js";
import { adminLoginLocked } from "../auth/login-limit.js";
import { getPrisma } from "../db.js";
import { TERMS_VERSION } from "../legal/terms.js";
import { Prisma } from "../generated/prisma/client.js";
import {
  hashPassword,
  verifyAgainstDummyHash,
  verifyPassword,
} from "../auth/password.js";
import { ADMIN_ROLES, requireAuth, signedInUserId } from "../auth/require-auth.js";
import {
  ADMIN_SESSION_DURATION_MS,
  createSession,
  endSession,
  getSessionUser,
  hashToken,
  sessionToken,
  sessionUserSelect,
  toSessionUser,
  type SessionUser,
} from "../auth/session.js";
import {
  changePasswordSchema,
  loginSchema,
  registerSchema,
} from "../auth/validation.js";

const DUPLICATE_EMAIL = "An account with this email already exists.";
const INVALID_LOGIN = "Invalid email or password.";
const USE_ADMIN_LOGIN = "Admin accounts sign in on the admin login page.";
const NOT_ADMIN = "This login is for DentiVara admins.";
const CLOSING_EMAIL =
  "This email belongs to an account that is being deleted. Log in to keep it instead.";
/** How long a closed account has to answer "Keep my account?" after logging in. */
const KEEP_CHOICE_MS = 15 * 60 * 1000;
const SUSPENDED =
  "This account has been suspended. Please contact DentiVara if you think this is a mistake.";
const LOCKED =
  "Too many failed sign-in attempts. Please wait 15 minutes and try again.";

export const authRouter = Router();

/**
 * POST /api/auth/register  { firstName, lastName, email, password, confirmPassword, acceptTerms }
 * 201 { user } and a session cookie | 400 { errors } | 409 { errors: { email } }
 */
authRouter.post("/register", async (req, res) => {
  const parsed = registerSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }

  const { firstName, lastName, email, password } = parsed.data;
  const prisma = getPrisma();
  const duplicate = () =>
    res.status(409).json({ errors: { email: [DUPLICATE_EMAIL] } });

  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true, deletionRequestedAt: true },
  });
  if (existing?.deletionRequestedAt) {
    // A closed account in its grace period: signing in restores it.
    res.status(409).json({ errors: { email: [CLOSING_EMAIL] } });
    return;
  }
  if (existing) {
    duplicate();
    return;
  }

  let user: SessionUser;
  try {
    const created = await prisma.user.create({
      data: {
        firstName,
        lastName,
        email,
        passwordHash: await hashPassword(password),
        termsAcceptedAt: new Date(),
        termsVersion: TERMS_VERSION,
        lastLoginAt: new Date(),
      },
      select: sessionUserSelect,
    });
    user = toSessionUser(created);
  } catch (error) {
    // Two sign-ups with the same email at the same moment: the unique index rejects the second.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      duplicate();
      return;
    }
    throw error;
  }

  await createSession(res, user.id);
  await recordActivity({ action: "user_registered", req, actor: user });
  res.status(201).json({ user });
});

/** Remembers when the user last signed in (the admin "Signed in today" figure). */
async function recordLogin(userId: string) {
  await getPrisma().user.update({
    where: { id: userId },
    data: { lastLoginAt: new Date() },
  });
}

/**
 * The user for an email and password, or null if either is wrong. `tried` is the email entered
 * and, when it belongs to an account, that account (for the activity log).
 */
async function checkCredentials(body: unknown) {
  const parsed = loginSchema.safeParse(body ?? {});
  if (!parsed.success)
    return { errors: z.flattenError(parsed.error).fieldErrors };
  const { email, password } = parsed.data;
  const user = await getPrisma().user.findUnique({
    where: { email },
    select: { ...sessionUserSelect, passwordHash: true },
  });
  const valid = user
    ? await verifyPassword(password, user.passwordHash)
    : await verifyAgainstDummyHash(password);
  const tried = user
    ? { id: user.id, name: toSessionUser(user).name, email: user.email }
    : { email };
  return { user: user && valid ? user : null, tried };
}

/**
 * POST /api/auth/login  { email, password } - applicants.
 * 200 { user } and a session cookie | 400 { errors } | 401 { message }
 * | 409 { message, code: "account_closing", deleteOn } for a closed account in its grace period:
 *   nothing changes until they choose. A 15-minute session is set that only POST
 *   /api/auth/keep-account accepts; logging out (or doing nothing) leaves the deletion as it is.
 * | 403 { message, code: "use_admin_login" } for admin and super admin accounts.
 * The 401 message never reveals whether the email or the password was wrong.
 */
authRouter.post("/login", async (req, res) => {
  const result = await checkCredentials(req.body);
  if ("errors" in result) {
    res.status(400).json({ errors: result.errors });
    return;
  }
  const { user } = result;
  if (!user) {
    await recordActivity({
      action: "user_login_failed",
      req,
      target: result.tried,
    });
    res.status(401).json({ message: INVALID_LOGIN });
    return;
  }
  if (ADMIN_ROLES.includes(user.role)) {
    res.status(403).json({ message: USE_ADMIN_LOGIN, code: "use_admin_login" });
    return;
  }
  if (user.suspendedAt) {
    res.status(403).json({ message: SUSPENDED, code: "suspended" });
    return;
  }
  if (user.deletionRequestedAt) {
    // Ask first: a login out of habit must not cancel a deletion they asked for.
    const deleteOn = deletionDate(user.deletionRequestedAt);
    const day = deleteOn.toLocaleDateString("en-US", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
    await createSession(res, user.id, KEEP_CHOICE_MS);
    res.status(409).json({
      message: `Your account is scheduled for deletion on ${day}. Do you want to keep it?`,
      code: "account_closing",
      deleteOn: deleteOn.toISOString(),
    });
    return;
  }
  await recordLogin(user.id);
  await createSession(res, user.id);
  await recordActivity({
    action: "user_login",
    req,
    actor: toSessionUser(user),
  });
  res.json({ user: toSessionUser(user) });
});

/**
 * POST /api/auth/keep-account - after logging in to a closed account (409 account_closing
 * above), the applicant chooses to keep it: the deletion is cancelled and they are signed in.
 * 200 { user } and a session cookie | 401 (no such login, or it took more than 15 minutes)
 */
authRouter.post("/keep-account", async (req, res) => {
  const token = sessionToken(req);
  const session = token
    ? await getPrisma().session.findUnique({
        where: { tokenHash: hashToken(token) },
        select: { expiresAt: true, user: { select: sessionUserSelect } },
      })
    : null;
  const user = session?.user;
  if (
    !session ||
    !user ||
    session.expiresAt.getTime() <= Date.now() ||
    !user.deletionRequestedAt ||
    user.suspendedAt
  ) {
    res.status(401).json({ message: "Please log in again." });
    return;
  }
  await cancelDeletion(user.id);
  await recordActivity({
    action: "account_restored",
    req,
    actor: toSessionUser(user),
  });
  // Swap the 15-minute session for a normal one.
  await endSession(req, res);
  await recordLogin(user.id);
  await createSession(res, user.id);
  await recordActivity({
    action: "user_login",
    req,
    actor: toSessionUser(user),
  });
  res.json({ user: toSessionUser(user) });
});

/**
 * POST /api/auth/admin/login  { email, password } - admins and super admins.
 * 200 { user } and an 8-hour session cookie | 400 | 401 | 403 { message, code: "not_admin" }
 * | 429 { message, code: "locked" } after 5 failures for the email (or 20 from the IP) in
 * 15 minutes.
 */
authRouter.post("/admin/login", async (req, res) => {
  // Too many recent failures for this email or IP: refuse before checking the password.
  const email = loginSchema.shape.email.safeParse(req.body?.email);
  if (email.success && (await adminLoginLocked(email.data, clientIp(req)))) {
    await recordActivity({
      action: "admin_login_locked",
      req,
      target: { email: email.data },
    });
    res.status(429).json({ message: LOCKED, code: "locked" });
    return;
  }
  const result = await checkCredentials(req.body);
  if ("errors" in result) {
    res.status(400).json({ errors: result.errors });
    return;
  }
  const { user } = result;
  if (!user) {
    // Wrong password (or no such account) on the admin login: logged with the email tried.
    await recordActivity({
      action: "admin_login_failed",
      req,
      target: result.tried,
    });
    res.status(401).json({ message: INVALID_LOGIN });
    return;
  }
  if (!ADMIN_ROLES.includes(user.role)) {
    res.status(403).json({ message: NOT_ADMIN, code: "not_admin" });
    return;
  }
  if (user.suspendedAt) {
    res.status(403).json({ message: SUSPENDED, code: "suspended" });
    return;
  }
  await recordLogin(user.id);
  await createSession(res, user.id, ADMIN_SESSION_DURATION_MS);
  await recordActivity({
    action: "admin_login",
    req,
    actor: { ...toSessionUser(user) },
  });
  res.json({ user: toSessionUser(user) });
});

/**
 * POST /api/auth/password { currentPassword, newPassword, confirmPassword } - the signed-in
 * user changes their password. 204 | 400 { errors }
 */
authRouter.post("/password", requireAuth, async (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }
  const prisma = getPrisma();
  const id = signedInUserId(res);
  const row = await prisma.user.findUnique({
    where: { id },
    select: { passwordHash: true },
  });
  if (
    !row ||
    !(await verifyPassword(parsed.data.currentPassword, row.passwordHash))
  ) {
    res.status(400).json({
      errors: { currentPassword: ["Your current password is wrong."] },
    });
    return;
  }
  await prisma.user.update({
    where: { id },
    data: { passwordHash: await hashPassword(parsed.data.newPassword) },
  });
  await recordActivity({
    action: "password_changed",
    req,
    actor: res.locals.user,
  });
  res.status(204).end();
});

/** POST /api/auth/logout - 204; deletes the session and clears the cookie. */
authRouter.post("/logout", async (req, res) => {
  // Who is signing out (nobody, if the session had already expired). Logged before the session
  // ends, so the time between ending it and answering stays as short as it was: the open page
  // can't notice the missing session first and redirect to /login without the message.
  const user = await getSessionUser(sessionToken(req));
  if (user) await recordActivity({ action: "logout", req, actor: user });
  await endSession(req, res);
  res.status(204).end();
});

/** GET /api/auth/me - 200 { user } for the signed-in user | 401. */
authRouter.get("/me", requireAuth, (_req, res) => {
  res.json({ user: res.locals.user });
});
