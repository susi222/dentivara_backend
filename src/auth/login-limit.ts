import { getPrisma } from "../db.js";

/**
 * Failed sign-ins for one email lock it for longer each time:
 *   3rd failure -> locked for 5 minutes
 *   5th failure -> locked for 10 minutes
 *   9th failure -> the account is locked until its owner resets the password ("Forgot
 *                  password", which proves they have the email) or a super admin unlocks it.
 * Timed locks run from the latest failure. Failures 4 and 6-8 don't lock on their own.
 */
export const LOCK_STEPS: readonly { failures: number; minutes: number }[] = [
  { failures: 3, minutes: 5 },
  { failures: 5, minutes: 10 },
];
export const ACCOUNT_LOCK_FAILURES = 9;
/**
 * Failures are counted since the email's last successful sign-in, password change or unlock,
 * and only this far back.
 */
export const FAILURE_MEMORY_MS = 24 * 60 * 60 * 1000;
/**
 * Failed sign-ins from one IP address (any emails) within IP_WINDOW_MS before it is locked.
 * High on purpose: many people share one address (college or coaching Wi-Fi, mobile data in
 * India), so only someone guessing across many accounts reaches it; each account has its
 * own lock (QA Security 2, bug 13).
 */
export const MAX_FAILURES_PER_IP = 100;
export const IP_WINDOW_MS = 15 * 60 * 1000;

/** The activity log entries that count as failed sign-ins. */
const FAILED_LOGINS = ["admin_login_failed", "user_login_failed"];

/**
 * Why sign-in is refused: a timed lock ("wait"), or the account is locked until the password
 * is reset ("account").
 */
export type LoginLock =
  { kind: "wait"; minutesLeft: number } | { kind: "account" };

/**
 * The lock for an email, given its failed sign-ins since its last fresh start, newest first.
 * Only the count and the newest failure matter.
 */
export function emailLock(
  failures: readonly Date[],
  now = new Date(),
): LoginLock | null {
  if (failures.length >= ACCOUNT_LOCK_FAILURES) return { kind: "account" };
  const step = LOCK_STEPS.find((s) => s.failures === failures.length);
  if (!step) return null;
  const ms = failures[0].getTime() + step.minutes * 60_000 - now.getTime();
  return ms > 0 ? { kind: "wait", minutesLeft: Math.ceil(ms / 60_000) } : null;
}

/** The email's failed sign-ins since its last fresh start (at most ACCOUNT_LOCK_FAILURES). */
async function recentFailures(email: string, now: Date): Promise<Date[]> {
  const prisma = getPrisma();
  // A sign-in or password change by the owner, or an unlock or password reset by a super
  // admin, starts the count again.
  const freshStart = await prisma.auditLog.findFirst({
    where: {
      OR: [
        {
          action: { in: ["admin_login", "user_login", "password_changed"] },
          actorEmail: email,
        },
        {
          action: { in: ["account_unlocked", "password_reset"] },
          targetEmail: email,
        },
      ],
    },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  const memoryStart = new Date(now.getTime() - FAILURE_MEMORY_MS);
  const since =
    freshStart && freshStart.createdAt > memoryStart
      ? freshStart.createdAt
      : memoryStart;
  const failures = await prisma.auditLog.findMany({
    where: {
      action: { in: FAILED_LOGINS },
      targetEmail: email,
      createdAt: { gt: since },
    },
    orderBy: { createdAt: "desc" },
    take: ACCOUNT_LOCK_FAILURES,
    select: { createdAt: true },
  });
  return failures.map((f) => f.createdAt);
}

/**
 * Whether the login should refuse this attempt, checked before the password. `account` is the
 * account with this email (null if there is none): a locked account stays locked however long
 * ago the failures were.
 */
export async function loginLocked(
  email: string,
  ip: string | null,
  account: { signInLockedAt: Date | null } | null,
  now = new Date(),
): Promise<LoginLock | null> {
  if (account?.signInLockedAt) return { kind: "account" };
  const [failures, byIp] = await Promise.all([
    recentFailures(email, now),
    ip
      ? getPrisma().auditLog.count({
          where: {
            action: { in: FAILED_LOGINS },
            ip,
            createdAt: { gte: new Date(now.getTime() - IP_WINDOW_MS) },
          },
        })
      : Promise.resolve(0),
  ]);
  const lock = emailLock(failures, now);
  if (lock?.kind === "account") return lock;
  const ipMinutes = byIp >= MAX_FAILURES_PER_IP ? IP_WINDOW_MS / 60_000 : 0;
  const minutesLeft = Math.max(lock?.minutesLeft ?? 0, ipMinutes);
  return minutesLeft > 0 ? { kind: "wait", minutesLeft } : null;
}

/**
 * After a failed sign-in has been logged: whether the email has now reached
 * ACCOUNT_LOCK_FAILURES. For a real account this locks it; `newlyLocked` is true only the
 * first time, so the owner is emailed once. An email without an account gets the same answer,
 * so the lock reveals nothing about who has an account.
 */
export async function lockAfterFailure(
  email: string,
  userId: string | null,
  now = new Date(),
): Promise<{ locked: boolean; newlyLocked: boolean }> {
  const failures = await recentFailures(email, now);
  if (failures.length < ACCOUNT_LOCK_FAILURES)
    return { locked: false, newlyLocked: false };
  if (!userId) return { locked: true, newlyLocked: false };
  const { count } = await getPrisma().user.updateMany({
    where: { id: userId, signInLockedAt: null },
    data: { signInLockedAt: now },
  });
  return { locked: true, newlyLocked: count === 1 };
}
