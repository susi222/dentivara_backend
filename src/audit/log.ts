import type { Request } from "express";
import { getPrisma } from "../db.js";

/** Everything the activity log records. */
export const AUDIT_ACTIONS = [
  "admin_login",
  "admin_login_failed",
  "admin_login_locked",
  "user_viewed",
  "admin_added",
  "admin_removed",
  // Older entries: a super admin made an account an admin, or an admin a regular user again.
  "admin_promoted",
  "admin_demoted",
  // A super admin gave an account a new role (detail: "from User to Admin").
  "role_changed",
  "password_changed",
  "account_suspended",
  "account_reactivated",
  // Password sign-in locked after too many failures (no actor), or unlocked by a super admin.
  "account_locked",
  "account_unlocked",
  "account_deleted",
  "password_reset",
  "users_exported",
  "activity_exported",
  // Account events, for every account (applicants too).
  "user_registered",
  // An applicant entered the code emailed at sign-up.
  "email_verified",
  "user_login",
  "user_login_failed",
  "logout",
  // An applicant deleted their own account (closed at once, deleted for good after the grace
  // period), cancelled that by signing in again, or downloaded their data.
  "account_closed",
  "account_restored",
  "data_exported",
  // A closed account's grace period ended and it was deleted for good (the daily clean-up).
  "account_erased",
  // An applicant agreed to an updated version of the terms.
  "terms_accepted",
  // What applicants do in the app (the detail says which school, field or checklist item).
  "profile_updated",
  "school_saved",
  "school_unsaved",
  "application_added",
  "application_updated",
  "application_removed",
  "interview_prep_updated",
  // A super admin gave an applicant a plan or service (detail: "Pro"), or ended a plan early.
  "plan_granted",
  "plan_ended",
  "plan_changed",
  // An applicant paid online (detail: what and how much), or a card payment failed.
  "payment_succeeded",
  "payment_failed",
  // A plan was cancelled (by the applicant or a super admin; detail: the plan and the refund),
  // or a refund Stripe refused (a super admin follows up).
  "plan_cancelled",
  "refund_failed",
  // An applicant switched the optional emails (tips and updates) on or off.
  "email_preference_changed",
  // The daily job emailed "your plan renews soon" or "your plan ends in 7 days" (detail: the
  // plan and the date).
  "renewal_reminder_sent",
  "plan_ending_email_sent",
  // Asked for a password reset email ("Forgot password?"), or for a new sign-up code.
  "password_reset_requested",
  "verification_code_resent",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

type Person = { id: string; name: string; email: string; role?: string };

/**
 * Repeats within this time count once: the same admin opening the same profile (a reload),
 * or a double click saving the same school twice.
 */
const REPEAT_MS = 60_000;
const ONCE_PER_MINUTE: readonly AuditAction[] = [
  "user_viewed",
  "school_saved",
  "school_unsaved",
  "application_added",
  "application_removed",
];

/**
 * The Profile page saves as you type: one person's profile changes within this time are one
 * entry, listing every field they changed.
 */
const PROFILE_MERGE_MS = 10 * 60_000;

/** The visitor's IP address (the first one forwarded by the frontend, if any). */
export function clientIp(req: Request): string | null {
  const forwarded = req.headers["x-forwarded-for"];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)
    ?.split(",")[0]
    ?.trim();
  return (first || req.ip || null)?.slice(0, 64) ?? null;
}

/**
 * Adds an entry to the activity log. A failure is reported but never breaks the request: the
 * admin's action has already happened.
 */
export async function recordActivity(entry: {
  action: AuditAction;
  /** The request it came from; none for the daily clean-up. */
  req?: Request;
  actor?: Person | null;
  target?: { id?: string; name?: string; email?: string } | null;
  /** What exactly: the school, the profile fields, the checklist item. */
  detail?: string | null;
}) {
  try {
    const prisma = getPrisma();
    const detail = entry.detail?.slice(0, 500) || null;
    if (ONCE_PER_MINUTE.includes(entry.action) && entry.actor) {
      const recent = await prisma.auditLog.findFirst({
        where: {
          action: entry.action,
          actorId: entry.actor.id,
          targetId: entry.target?.id ?? null,
          detail,
          createdAt: { gte: new Date(Date.now() - REPEAT_MS) },
        },
        select: { id: true },
      });
      if (recent) return;
    }
    if (entry.action === "profile_updated" && entry.actor) {
      const recent = await prisma.auditLog.findFirst({
        where: {
          action: "profile_updated",
          actorId: entry.actor.id,
          createdAt: { gte: new Date(Date.now() - PROFILE_MERGE_MS) },
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, detail: true },
      });
      if (recent) {
        const fields = new Set([
          ...(recent.detail ?? "").split(", ").filter(Boolean),
          ...(detail ?? "").split(", ").filter(Boolean),
        ]);
        await prisma.auditLog.update({
          where: { id: recent.id },
          data: {
            detail: [...fields].join(", ").slice(0, 500),
            createdAt: new Date(),
          },
        });
        return;
      }
    }
    await prisma.auditLog.create({
      data: {
        action: entry.action,
        actorId: entry.actor?.id ?? null,
        actorName: entry.actor?.name ?? null,
        actorEmail: entry.actor?.email || null,
        actorRole: entry.actor?.role ?? null,
        targetId: entry.target?.id ?? null,
        targetName: entry.target?.name ?? null,
        targetEmail: entry.target?.email || null,
        detail,
        ip: entry.req ? clientIp(entry.req) : null,
      },
    });
  } catch (error) {
    console.error("Could not record activity", error);
  }
}

/** Entries per page on the Activity page. */
export const ACTIVITY_PAGE_SIZE = 30;

export type ActivityFilters = {
  actions?: AuditAction[];
  /** Only what this admin did. */
  actorId?: string;
  /** Everything by or about this account (its history). */
  userId?: string;
  /** Only what staff did (and failed admin sign-ins), or only applicants. */
  who?: "staff" | "applicants";
  /** "2026-11-30": from the start of this day (UTC). */
  from?: string;
  /** "2026-11-30": to the end of this day (UTC). */
  to?: string;
};

/** Entries by staff, or by applicants; failed sign-ins go by the login page they came from. */
const WHO = {
  staff: {
    OR: [
      { actorRole: { in: ["admin", "super_admin"] } },
      { action: { in: ["admin_login_failed", "admin_login_locked"] } },
    ],
  },
  applicants: {
    OR: [{ actorRole: "user" }, { action: "user_login_failed" }],
  },
};

export function activityWhere({
  actions,
  actorId,
  userId,
  who,
  from,
  to,
}: ActivityFilters) {
  const all = [
    ...(userId ? [{ OR: [{ actorId: userId }, { targetId: userId }] }] : []),
    ...(who ? [WHO[who]] : []),
  ];
  return {
    ...(actions?.length && { action: { in: actions } }),
    ...(actorId && { actorId }),
    ...(all.length && { AND: all }),
    ...((from || to) && {
      createdAt: {
        ...(from && { gte: new Date(`${from}T00:00:00.000Z`) }),
        ...(to && { lte: new Date(`${to}T23:59:59.999Z`) }),
      },
    }),
  };
}

/** Every matching entry, newest first, for the download (at most 10,000). */
export async function allActivity(filters: ActivityFilters) {
  return getPrisma().auditLog.findMany({
    where: activityWhere(filters),
    orderBy: { createdAt: "desc" },
    take: 10_000,
  });
}

/** A page of the activity log, newest first, with the filters. */
export async function listActivity({
  page = 1,
  ...filters
}: ActivityFilters & { page?: number }) {
  const where = activityWhere(filters);
  const prisma = getPrisma();
  const [total, entries] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * ACTIVITY_PAGE_SIZE,
      take: ACTIVITY_PAGE_SIZE,
    }),
  ]);
  return { entries, total, page, pageSize: ACTIVITY_PAGE_SIZE };
}
