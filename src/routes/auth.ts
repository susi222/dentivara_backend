import { waitUntil } from "@vercel/functions";
import { Router } from "express";
import { z } from "zod";
import { cancelDeletion, deletionDate } from "../account/deletion.js";
import { clientIp, recordActivity } from "../audit/log.js";
import {
  lockAfterFailure,
  loginLocked,
  type LoginLock,
} from "../auth/login-limit.js";
import { getPrisma } from "../db.js";
import { TERMS_VERSION } from "../legal/terms.js";
import { Prisma } from "../generated/prisma/client.js";
import {
  hashPassword,
  verifyAgainstDummyHash,
  verifyPassword,
} from "../auth/password.js";
import {
  ADMIN_ROLES,
  requireAuth,
  requireSignedIn,
  signedInUserId,
} from "../auth/require-auth.js";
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
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetCode,
  resetPasswordSchema,
} from "../auth/validation.js";
import {
  canReceiveEmail,
  checkVerificationCode,
  createVerificationCode,
  eraseAccount,
  isUnconfirmed,
  markEmailVerified,
  verificationEmail,
  verificationSendAllowed,
} from "../auth/email-verification.js";
import { DUPLICATE_PHONE, phoneKey } from "../auth/phone.js";
import {
  checkResetCode,
  completeReset,
  createResetCode,
  lockedEmail,
  resetEmail,
  resetRequestAllowed,
} from "../auth/password-reset.js";
import { sendEmail } from "../email/send.js";
import {
  cancelSignup,
  checkPendingCode,
  clearSignupCookie,
  completeSignup,
  newPendingCode,
  pendingSignupFor,
  reissueSignupCookie,
  startSignup,
} from "../auth/pending-signup.js";

const DUPLICATE_EMAIL = "An account with this email already exists.";
const INVALID_LOGIN = "Invalid email or password.";
const CLOSING_EMAIL =
  "This email belongs to an account that is being deleted. Log in to keep it instead.";
/** How long a closed account has to answer "Keep my account?" after logging in. */
const KEEP_CHOICE_MS = 15 * 60 * 1000;
const SUSPENDED =
  "This account has been suspended. Please contact DentiVara if you think this is a mistake.";
const ACCOUNT_LOCKED =
  "Your account has been locked after too many failed sign-in attempts. Reset your password to unlock it, or contact support.";
/** The 429 answer to a locked sign-in: how long to wait, or how to unlock the account. */
function lockedAnswer(lock: LoginLock) {
  if (lock.kind === "account")
    return { message: ACCOUNT_LOCKED, code: "account_locked" };
  const m = lock.minutesLeft;
  return {
    message: `Too many failed sign-in attempts. Please wait ${m} minute${m === 1 ? "" : "s"} and try again.`,
    code: "locked",
  };
}
const RESET_SENT =
  "If an account exists for that email, we've sent it a 6-digit code. It expires in 10 minutes.";
const CODE_INVALID =
  "That code is wrong or has expired. Check the latest email, or ask for a new code.";
const VERIFY_CODE_INVALID =
  "That code is wrong or has expired. Check the latest email, or send a new code.";
const VERIFY_TOO_MANY =
  "You've asked for several codes in a short time. Please wait 15 minutes, then try again.";
const VERIFY_SEND_FAILED =
  "We couldn't send the email just now. Please try again in a minute.";
const SIGNUP_EXPIRED =
  "Your sign-up has expired or was replaced by a newer one. Please sign up again.";
const SIGNUP_PENDING =
  "You haven't confirmed your email yet. Enter the code we emailed you to finish signing up.";

/** Emails a sign-up code to a pending sign-up; false if the email provider refused it. */
async function sendSignupCode(
  to: { email: string; firstName: string },
  code: string,
) {
  try {
    // Test addresses (example.com etc.) can't receive it: QA confirms those with the master code.
    if (canReceiveEmail(to.email)) {
      await sendEmail(verificationEmail(to.email, to.firstName, code));
    }
    return true;
  } catch (error) {
    console.error("Could not send a verification email", error);
    return false;
  }
}

/** Emails a new verification code; false if the email provider refused it. */
async function sendVerificationCode(user: {
  id: string;
  email: string;
  firstName: string;
}) {
  try {
    const code = await createVerificationCode(user.id);
    // Test addresses (example.com etc.) can't receive it: QA confirms those with the master code.
    if (canReceiveEmail(user.email)) {
      await sendEmail(verificationEmail(user.email, user.firstName, code));
    }
    return true;
  } catch (error) {
    console.error("Could not send a verification email", error);
    return false;
  }
}

/** The "Forgot password" answer always takes at least this long (see the route). */
const FORGOT_MIN_MS = 1000;

export const authRouter = Router();

/**
 * POST /api/auth/register
 *   { firstName, lastName, email, phone, password, confirmPassword, acceptTerms }
 * 202 { email }: no account yet. The sign-up is kept as pending (pending-signup.ts), a 6-digit
 * code is emailed, and the browser gets a sign-up cookie; the account is made when the code is
 * entered (POST /api/auth/verify-email).
 * | 400 { errors } | 409 { errors: { email?, phone? } } when an account already uses either.
 */
authRouter.post("/register", async (req, res) => {
  const parsed = registerSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }

  const { firstName, lastName, email, phone, password, marketingEmails } =
    parsed.data;
  const prisma = getPrisma();
  const key = phoneKey(phone);

  const owner = {
    id: true,
    email: true,
    role: true,
    emailVerifiedAt: true,
    deletionRequestedAt: true,
  } as const;
  /**
   * The accounts already using this email or phone number: `errors` names the fields taken by
   * confirmed accounts (409). Accounts whose email was never confirmed don't hold either:
   * nobody proved the email was theirs (e.g. a typo in it), so they are `replaceable`.
   */
  const duplicates = async () => {
    const [byEmail, byPhone] = await Promise.all([
      prisma.user.findUnique({ where: { email }, select: owner }),
      prisma.user.findUnique({ where: { phoneKey: key }, select: owner }),
    ]);
    const errors: Record<string, string[]> = {};
    if (byEmail && !isUnconfirmed(byEmail)) {
      // A closed account in its grace period: signing in restores it.
      errors.email = [
        byEmail.deletionRequestedAt ? CLOSING_EMAIL : DUPLICATE_EMAIL,
      ];
    }
    if (byPhone && !isUnconfirmed(byPhone)) errors.phone = [DUPLICATE_PHONE];
    const replaceable = [byEmail, byPhone].filter(
      (row, i, rows) =>
        row &&
        isUnconfirmed(row) &&
        rows.findIndex((r) => r?.id === row.id) === i,
    ) as NonNullable<typeof byEmail>[];
    return {
      errors: Object.keys(errors).length ? errors : null,
      replaceable,
    };
  };

  const { errors: taken, replaceable } = await duplicates();
  if (taken) {
    res.status(409).json({ errors: taken });
    return;
  }
  // Accounts made before sign-up waited for the code, never confirmed: they give way.
  for (const account of replaceable) await eraseAccount(account);

  const code = await startSignup(res, {
    email,
    firstName,
    lastName,
    phone,
    phoneKey: key,
    passwordHash: await hashPassword(password),
    termsVersion: TERMS_VERSION,
    marketingEmails,
  });
  // Emailed in the background: Gmail can take several seconds, and the sign-up page shouldn't
  // wait for it. If it fails, the verification page can send a new code. (On Vercel, waitUntil
  // keeps the function running until the email is sent.)
  waitUntil(sendSignupCode({ email, firstName }, code));
  res.status(202).json({ email });
});

/**
 * GET /api/auth/signup - the sign-up waiting for its code in this browser: 200 { email } | 404.
 * DELETE /api/auth/signup - cancels it ("Wrong email? Sign up again"): 204.
 */
authRouter.get("/signup", async (req, res) => {
  const pending = await pendingSignupFor(req);
  if (!pending) {
    clearSignupCookie(res);
    res.status(404).json({ message: SIGNUP_EXPIRED, code: "signup_expired" });
    return;
  }
  res.json({ email: pending.email });
});
authRouter.delete("/signup", async (req, res) => {
  await cancelSignup(req, res);
  res.status(204).end();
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
  // Whether the email belongs to an admin account, even when the password was wrong: failed
  // sign-ins to staff accounts are logged as admin_login_failed.
  const triedAdmin = !!user && ADMIN_ROLES.includes(user.role);
  return {
    user: user && valid ? user : null,
    // The account for the email, even when the password was wrong.
    account: user,
    tried,
    triedAdmin,
  };
}

/**
 * POST /api/auth/login  { email, password } - every account: applicants, admins and super
 * admins all sign in here. Admins and super admins get an 8-hour session (applicants 7 days).
 * 200 { user } and a session cookie | 400 { errors } | 401 { message }
 * | 403 { message, code: "suspended" }
 * | 409 { message, code: "account_closing", deleteOn } for a closed account in its grace period:
 *   nothing changes until they choose. A 15-minute session is set that only POST
 *   /api/auth/keep-account accepts; logging out (or doing nothing) leaves the deletion as it is.
 * | 429 { message, code: "locked" } during a timed lock (3 failures: 5 minutes, 5 failures:
 *   10 minutes; or 100 failures from the IP in 15 minutes)
 * | 429 { message, code: "account_locked" } from the 9th failure on: the account stays locked
 *   until its password is reset or a super admin unlocks it, and the owner is emailed once.
 * Locks are checked before the password, and answered the same way for every email (staff,
 * applicant or no account), so they reveal nothing about who has an account. See login-limit.ts.
 * The 401 message never reveals whether the email or the password was wrong.
 */
authRouter.post("/login", async (req, res) => {
  // Too many recent failures for this email or IP: refuse before checking the password.
  const email = loginSchema.shape.email.safeParse(req.body?.email);
  if (email.success) {
    const account = await getPrisma().user.findUnique({
      where: { email: email.data },
      select: { role: true, signInLockedAt: true },
    });
    const lock = await loginLocked(email.data, clientIp(req), account);
    if (lock) {
      if (account && ADMIN_ROLES.includes(account.role)) {
        await recordActivity({
          action: "admin_login_locked",
          req,
          target: { email: email.data },
        });
      }
      res.status(429).json(lockedAnswer(lock));
      return;
    }
  }
  const result = await checkCredentials(req.body);
  if ("errors" in result) {
    res.status(400).json({ errors: result.errors });
    return;
  }
  const { user } = result;
  if (!user && !result.account && email.success) {
    const pending = await getPrisma().pendingSignup.findUnique({
      where: { email: email.data },
    });
    if (
      pending &&
      pending.expiresAt > new Date() &&
      (await verifyPassword(
        String(req.body?.password ?? ""),
        pending.passwordHash,
      ))
    ) {
      // Their sign-up isn't finished: this browser can enter the code (or ask for a new one).
      await reissueSignupCookie(res, pending);
      res.status(409).json({ message: SIGNUP_PENDING, code: "verify_email" });
      return;
    }
  }
  if (!user) {
    // Logged with the email tried, as a staff or an applicant failure by the account's role.
    await recordActivity({
      action: result.triedAdmin ? "admin_login_failed" : "user_login_failed",
      req,
      target: result.tried,
    });
    const { account } = result;
    const { locked, newlyLocked } = await lockAfterFailure(
      result.tried.email,
      account?.id ?? null,
    );
    if (locked) {
      if (account && newlyLocked) {
        await recordActivity({
          action: "account_locked",
          req,
          target: result.tried,
        });
        // The owner hears about it, in case it wasn't them. A failed email never blocks this.
        await sendEmail(lockedEmail(account.email, account.firstName)).catch(
          (error: unknown) => console.error("Could not send lock email", error),
        );
      }
      res.status(429).json(lockedAnswer({ kind: "account" }));
      return;
    }
    res.status(401).json({ message: INVALID_LOGIN });
    return;
  }
  if (user.suspendedAt) {
    res.status(403).json({ message: SUSPENDED, code: "suspended" });
    return;
  }
  const isAdmin = ADMIN_ROLES.includes(user.role);
  if (!isAdmin && user.deletionRequestedAt) {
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
  await createSession(
    res,
    user.id,
    isAdmin ? ADMIN_SESSION_DURATION_MS : undefined,
  );
  await recordActivity({
    action: isAdmin ? "admin_login" : "user_login",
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
 * POST /api/auth/forgot-password { email } - emails a 6-digit code to reset the password.
 * 200 { message } whatever the email: the answer (and, roughly, its timing) is the same whether
 * or not an account exists, so the form can't be used to find out who has one.
 * 400 { errors } for a malformed email.
 * Nothing is sent for suspended accounts, accounts being deleted, or past the request limit
 * (3 codes per account, 10 per IP address, in 15 minutes).
 */
authRouter.post("/forgot-password", async (req, res) => {
  const started = Date.now();
  const parsed = forgotPasswordSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }

  try {
    const user = await getPrisma().user.findUnique({
      where: { email: parsed.data.email },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        suspendedAt: true,
        deletionRequestedAt: true,
      },
    });
    const ip = clientIp(req);
    if (
      user &&
      !user.suspendedAt &&
      !user.deletionRequestedAt &&
      (await resetRequestAllowed(user.id, ip))
    ) {
      const code = await createResetCode(user.id, ip);
      await sendEmail(resetEmail(user.email, user.firstName, code));
      await recordActivity({
        action: "password_reset_requested",
        req,
        actor: {
          id: user.id,
          name: `${user.firstName} ${user.lastName}`.trim(),
          email: user.email,
          role: user.role,
        },
      });
    }
  } catch (error) {
    // Reported, but the answer stays the same: an error must not reveal that the account exists.
    console.error("Could not send a password reset email", error);
  }

  // Pad the answer so it takes as long when no email was sent.
  const wait = FORGOT_MIN_MS - (Date.now() - started);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  res.json({ message: RESET_SENT });
});

/**
 * POST /api/auth/reset-password { email, code, password, confirmPassword } - sets a new password
 * with the emailed code. The code stops working and every session of the account is ended; the
 * user then logs in with the new password. Each code allows 5 tries.
 * 204 | 400 { errors } | 400 { message, code: "invalid_code" } (wrong, expired or used-up code,
 * or an email without an account: all answered alike)
 */
authRouter.post("/reset-password", async (req, res) => {
  const parsed = resetPasswordSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }
  const { email, code, password } = parsed.data;
  const userId = await checkResetCode(email, code);
  if (!userId) {
    res.status(400).json({ message: CODE_INVALID, code: "invalid_code" });
    return;
  }
  await completeReset(userId, password);
  const user = await getPrisma().user.findUnique({
    where: { id: userId },
    select: sessionUserSelect,
  });
  if (user) {
    await recordActivity({
      action: "password_changed",
      req,
      actor: toSessionUser(user),
      detail: "with a reset code from their email",
    });
  }
  res.status(204).end();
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
    data: {
      passwordHash: await hashPassword(parsed.data.newPassword),
      signInLockedAt: null,
    },
  });
  await recordActivity({
    action: "password_changed",
    req,
    actor: res.locals.user,
    detail: "on their account page",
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

/**
 * POST /api/auth/verify-email { code } - the code emailed at sign-up.
 * - A pending sign-up in this browser (sign-up cookie): the right code makes the account
 *   (verified), signs them in and deletes the pending sign-up. 201 { user } and a session
 *   cookie | 404 { message, code: "signup_expired" } when there is no pending sign-up (any
 *   more) | 409 { errors } if an account took the email or phone number in the meantime.
 * - A signed-in applicant whose account was made before sign-up waited for the code: marks it
 *   verified. 200 { user } (also when it already was).
 * Both: 400 { errors } for a malformed code | 400 { message, code: "invalid_code" } for a wrong,
 * expired or used-up one (each code allows 5 tries).
 */
authRouter.post("/verify-email", async (req, res) => {
  const user = await getSessionUser(sessionToken(req));
  if (user?.emailVerified) {
    res.json({ user });
    return;
  }
  const parsed = z.object({ code: resetCode }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ errors: z.flattenError(parsed.error).fieldErrors });
    return;
  }

  if (user) {
    const match = await checkVerificationCode(user.id, parsed.data.code);
    if (!match) {
      res
        .status(400)
        .json({ message: VERIFY_CODE_INVALID, code: "invalid_code" });
      return;
    }
    await markEmailVerified(user.id);
    const verified = { ...user, emailVerified: true };
    await recordActivity({
      action: "email_verified",
      req,
      actor: verified,
      detail: match === "master" ? "with the QA master code" : null,
    });
    res.json({ user: verified });
    return;
  }

  const pending = await pendingSignupFor(req);
  if (!pending) {
    clearSignupCookie(res);
    res.status(404).json({ message: SIGNUP_EXPIRED, code: "signup_expired" });
    return;
  }
  const match = await checkPendingCode(pending, parsed.data.code);
  if (!match) {
    res
      .status(400)
      .json({ message: VERIFY_CODE_INVALID, code: "invalid_code" });
    return;
  }
  let created: SessionUser;
  try {
    created = await completeSignup(pending);
  } catch (error) {
    // Someone else confirmed an account with this email or phone number in the meantime.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      await cancelSignup(req, res);
      res.status(409).json({
        errors: { email: [DUPLICATE_EMAIL] },
        message: "An account with this email or phone number already exists.",
      });
      return;
    }
    throw error;
  }
  clearSignupCookie(res);
  await Promise.all([
    createSession(res, created.id),
    recordActivity({
      action: "user_registered",
      req,
      actor: created,
      detail:
        match === "master" ? "email confirmed with the QA master code" : null,
    }),
  ]);
  res.status(201).json({ user: created });
});

/**
 * POST /api/auth/resend-verification - emails a new code (the earlier one stops working), to
 * this browser's pending sign-up or to the signed-in applicant not verified yet.
 * 200 { message } | 429 { message } past 4 codes in 15 minutes | 502 { message } if the email
 * couldn't be sent | 404 { message, code: "signup_expired" } when there is neither.
 */
authRouter.post("/resend-verification", async (req, res) => {
  const user = await getSessionUser(sessionToken(req));
  if (user?.emailVerified) {
    res.json({ message: "Your email is already verified." });
    return;
  }
  if (user) {
    if (!(await verificationSendAllowed(user.id))) {
      res.status(429).json({ message: VERIFY_TOO_MANY });
      return;
    }
    const row = await getPrisma().user.findUnique({
      where: { id: user.id },
      select: { firstName: true },
    });
    const sent = await sendVerificationCode({
      id: user.id,
      email: user.email,
      firstName: row?.firstName ?? "",
    });
    if (!sent) {
      res.status(502).json({ message: VERIFY_SEND_FAILED });
      return;
    }
    await recordActivity({
      action: "verification_code_resent",
      req,
      actor: user,
    });
    res.json({ message: `We've sent a new code to ${user.email}.` });
    return;
  }

  const pending = await pendingSignupFor(req);
  if (!pending) {
    clearSignupCookie(res);
    res.status(404).json({ message: SIGNUP_EXPIRED, code: "signup_expired" });
    return;
  }
  const code = await newPendingCode(pending);
  if (!code) {
    res.status(429).json({ message: VERIFY_TOO_MANY });
    return;
  }
  if (!(await sendSignupCode(pending, code))) {
    res.status(502).json({ message: VERIFY_SEND_FAILED });
    return;
  }
  res.json({ message: `We've sent a new code to ${pending.email}.` });
});

/**
 * GET /api/auth/me - 200 { user } for the signed-in user (also before they verify their email:
 * `emailVerified` says whether they have) | 401.
 */
authRouter.get("/me", requireSignedIn, (_req, res) => {
  res.json({ user: res.locals.user });
});
