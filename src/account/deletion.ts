import { recordActivity } from "../audit/log.js";
import { erasedPerson } from "../audit/privacy.js";
import { deleteAccount } from "../admin/queries.js";
import { getPrisma } from "../db.js";

/**
 * An applicant's own account deletion, with a grace period.
 *
 * Deleting closes the account at once (signed out everywhere, no sign-in to the app) and
 * deletes it permanently DELETION_GRACE_DAYS later, in the daily clean-up. Signing in again
 * before then cancels the deletion and restores everything. The Privacy Policy states the same
 * period (frontend/src/content/legal.ts: deletionGraceDays): change both together.
 *
 * A super admin deleting an account (admin pages) still deletes it at once.
 */

export const DELETION_GRACE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** When an account whose deletion was asked for at `requestedAt` is deleted permanently. */
export function deletionDate(requestedAt: Date) {
  return new Date(requestedAt.getTime() + DELETION_GRACE_DAYS * DAY_MS);
}

/** Closes the account and ends every session; returns when it will be deleted permanently. */
export async function requestDeletion(id: string, now = new Date()) {
  const prisma = getPrisma();
  await prisma.$transaction([
    prisma.user.update({ where: { id }, data: { deletionRequestedAt: now } }),
    prisma.session.deleteMany({ where: { userId: id } }),
  ]);
  return deletionDate(now);
}

/** Cancels a deletion that was asked for (the applicant signed in again in time). */
export async function cancelDeletion(id: string) {
  await getPrisma().user.update({
    where: { id },
    data: { deletionRequestedAt: null },
  });
}

/**
 * Permanently deletes every applicant account whose grace period has ended, with the same
 * erasure as an immediate deletion. Returns how many were deleted.
 */
export async function deleteClosedAccounts(now = new Date()) {
  const due = await getPrisma().user.findMany({
    where: {
      role: "user",
      deletionRequestedAt: {
        lte: new Date(now.getTime() - DELETION_GRACE_DAYS * DAY_MS),
      },
    },
    select: { id: true, email: true, role: true },
  });
  for (const account of due) {
    await deleteAccount(account);
    await recordActivity({
      action: "account_erased",
      actor: { ...erasedPerson(account.id), role: account.role },
    });
  }
  return due.length;
}
