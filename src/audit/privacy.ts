import type { Prisma } from "../generated/prisma/client.js";
import { getPrisma } from "../db.js";

/**
 * GDPR clean-up for the activity log and sessions.
 *
 * - When an applicant deletes their account (or an admin deletes it), every log entry about
 *   them shows DELETED_USER instead of their name and email (right to erasure). The entries
 *   themselves stay, so the log still shows that the account existed and was closed.
 *   Staff accounts keep their names, so the log still shows who did what.
 * - Once a day (src/cleanup.ts), entries older than ACTIVITY_RETENTION_MONTHS and expired
 *   sessions are deleted (storage limitation). The Privacy Policy states the same period
 *   (frontend/src/content/legal.ts: activityLogRetention): change both together.
 */

export const DELETED_USER = "Deleted user";
export const ACTIVITY_RETENTION_MONTHS = 12;

/** The person to record in the log for an applicant whose account is being deleted. */
export function erasedPerson(id: string) {
  return { id, name: DELETED_USER, email: "" };
}

/**
 * The updates that remove an applicant's name and email from the activity log, matched by
 * their id or, for failed sign-ins before the account was found, by the email they typed.
 * Returned (not run) so they can go in the same transaction as the account deletion.
 */
export function eraseFromActivityLog(
  prisma: ReturnType<typeof getPrisma>,
  person: { id: string; email: string },
): Prisma.PrismaPromise<Prisma.BatchPayload>[] {
  const email = { equals: person.email, mode: "insensitive" as const };
  return [
    prisma.auditLog.updateMany({
      where: { OR: [{ actorId: person.id }, { actorEmail: email }] },
      data: { actorName: DELETED_USER, actorEmail: null },
    }),
    prisma.auditLog.updateMany({
      where: { OR: [{ targetId: person.id }, { targetEmail: email }] },
      data: { targetName: DELETED_USER, targetEmail: null },
    }),
  ];
}

/** The date before which activity log entries are deleted. */
export function retentionCutoff(now = new Date()) {
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - ACTIVITY_RETENTION_MONTHS);
  return cutoff;
}

/** Deletes activity log entries past the retention period, and sessions that have expired. */
export async function deleteExpiredRecords(now = new Date()) {
  const prisma = getPrisma();
  const [activity, sessions] = await prisma.$transaction([
    prisma.auditLog.deleteMany({
      where: { createdAt: { lt: retentionCutoff(now) } },
    }),
    prisma.session.deleteMany({ where: { expiresAt: { lt: now } } }),
  ]);
  return { activity: activity.count, sessions: sessions.count };
}
