import { getPrisma } from "../db.js";

/** How far back failed sign-ins are counted, and how long a lock lasts. */
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
/** Failed sign-ins for one email within the window before that email is locked. */
export const MAX_FAILURES_PER_EMAIL = 5;
/** Failed sign-ins from one IP address (any emails) within the window before it is locked. */
export const MAX_FAILURES_PER_IP = 20;

/** The activity log entries that count as failed sign-ins. */
const FAILED_LOGINS = ["admin_login_failed", "user_login_failed"];

/**
 * True when the login should refuse this attempt: too many recent failed sign-ins for this
 * email, or from this IP address. Failures come from the activity log (admin_login_failed and
 * user_login_failed), so the lock lifts on its own 15 minutes after the failures.
 */
export async function loginLocked(
  email: string,
  ip: string | null,
  now = new Date(),
): Promise<boolean> {
  const since = new Date(now.getTime() - LOGIN_WINDOW_MS);
  const prisma = getPrisma();
  const [byEmail, byIp] = await Promise.all([
    prisma.auditLog.count({
      where: {
        action: { in: FAILED_LOGINS },
        targetEmail: email,
        createdAt: { gte: since },
      },
    }),
    ip
      ? prisma.auditLog.count({
          where: {
            action: { in: FAILED_LOGINS },
            ip,
            createdAt: { gte: since },
          },
        })
      : Promise.resolve(0),
  ]);
  return byEmail >= MAX_FAILURES_PER_EMAIL || byIp >= MAX_FAILURES_PER_IP;
}
