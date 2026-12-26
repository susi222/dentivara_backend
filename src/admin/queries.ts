import { listApplications } from "../applications/queries.js";
import { getPrisma } from "../db.js";
import { Prisma, type Plan, type Role } from "../generated/prisma/client.js";
import { effectivePlan } from "../plans/access.js";
import { SERVICES, type ServiceId } from "../plans/catalog.js";
import { termsUpToDate } from "../legal/terms.js";
import { profileSelect } from "../profile/select.js";
import { preparationReadiness } from "../readiness/calculate.js";

import { deletionDate } from "../account/deletion.js";
import { hashPassword } from "../auth/password.js";
import { isPerson, PEOPLE_ROLES, type AssignableRole } from "../auth/roles.js";
import { eraseFromActivityLog } from "../audit/privacy.js";
import {
  pageOfUsers,
  sortedUsers,
  userWhere,
  type UserListOptions,
} from "./list-options.js";

/**
 * Exactly what the user entered on their Profile page (profileSelect, never the password
 * hash), plus their account details.
 */
const adminUserSelect = {
  id: true,
  role: true,
  createdAt: true,
  updatedAt: true,
  lastLoginAt: true,
  suspendedAt: true,
  signInLockedAt: true,
  deletionRequestedAt: true,
  termsAcceptedAt: true,
  termsVersion: true,
  plan: true,
  planExpiresAt: true,
  ...profileSelect,
  _count: { select: { savedSchools: true, appliedSchools: true } },
} as const satisfies Prisma.UserSelect;

type AdminUserRow = Prisma.UserGetPayload<{ select: typeof adminUserSelect }>;

function toAdminUser({ _count, ...user }: AdminUserRow) {
  const {
    id,
    role,
    createdAt,
    updatedAt,
    lastLoginAt,
    suspendedAt,
    signInLockedAt,
    deletionRequestedAt,
    termsAcceptedAt,
    termsVersion,
    plan,
    planExpiresAt,
    ...profile
  } = user;
  const current = effectivePlan(plan, planExpiresAt);
  return {
    id,
    role,
    createdAt,
    updatedAt,
    lastLoginAt,
    suspendedAt,
    // Locked after too many failed sign-ins (see src/auth/login-limit.ts); null: open.
    signInLockedAt,
    // The applicant deleted their account: closed, and deleted for good on deleteOn.
    deleteOn: deletionRequestedAt ? deletionDate(deletionRequestedAt) : null,
    termsAcceptedAt,
    termsVersion,
    termsUpToDate: termsUpToDate({ role, termsVersion }),
    // The plan in force now (Free once a paid plan has run out) and when it ends.
    plan: current,
    planExpiresAt: current === "free" ? null : planExpiresAt,
    profile,
    readiness: preparationReadiness(profile),
    savedCount: _count.savedSchools,
    applicationCount: _count.appliedSchools,
  };
}

export type AdminUser = ReturnType<typeof toAdminUser>;

/** A page of applicants: search, filters, sort and page (see list-options.ts). */
export async function listUsers(options: UserListOptions) {
  // Readiness is worked out, not stored, so its filter and sort run here, after the database
  // filters. Fine for thousands of applicants.
  const rows = await getPrisma().user.findMany({
    where: userWhere(options),
    select: adminUserSelect,
  });
  return pageOfUsers(rows.map(toAdminUser), options);
}

/** Every matching applicant, sorted, for the CSV download. */
export async function exportUsers(options: UserListOptions) {
  const rows = await getPrisma().user.findMany({
    where: userWhere(options),
    select: adminUserSelect,
  });
  return sortedUsers(rows.map(toAdminUser), options);
}

/**
 * One applicant's or instructor's full profile and their applications, or null if there is no
 * such account (staff accounts are not shown here).
 */
export async function getUser(id: string) {
  const row = await getPrisma().user.findFirst({
    where: { id, role: { in: [...PEOPLE_ROLES] } },
    select: adminUserSelect,
  });
  if (!row) return null;
  return { user: toAdminUser(row), applications: await listApplications(id) };
}

/** Admin and super admin accounts, super admins first, then by name. */
export async function listStaff() {
  return getPrisma().user.findMany({
    where: { role: { in: ["admin", "super_admin"] } },
    orderBy: [{ role: "desc" }, { firstName: "asc" }],
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      role: true,
      createdAt: true,
      lastLoginAt: true,
      suspendedAt: true,
      signInLockedAt: true,
    },
  });
}

export type StaffMember = Awaited<ReturnType<typeof listStaff>>[number];

/** Creates an admin account. Null when the email is already used by any account. */
export async function createAdmin(data: {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
}): Promise<StaffMember | null> {
  const prisma = getPrisma();
  const existing = await prisma.user.findUnique({
    where: { email: data.email },
    select: { id: true },
  });
  if (existing) return null;
  try {
    return await prisma.user.create({
      data: {
        firstName: data.firstName,
        lastName: data.lastName,
        email: data.email,
        passwordHash: await hashPassword(data.password),
        role: "admin",
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        role: true,
        createdAt: true,
        lastLoginAt: true,
        suspendedAt: true,
        signInLockedAt: true,
      },
    });
  } catch (error) {
    // Two super admins adding the same email at the same moment: the unique index stops one.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return null;
    }
    throw error;
  }
}

/** The role of an account, or null if there is no such account. */
export async function userRole(id: string): Promise<Role | null> {
  const row = await getPrisma().user.findUnique({
    where: { id },
    select: { role: true },
  });
  return row?.role ?? null;
}

/** Deletes an admin account and its sessions; returns who it was. */
export async function deleteAdmin(id: string) {
  return getPrisma().user.delete({
    where: { id },
    select: { id: true, firstName: true, lastName: true, email: true },
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Figures for the top of the admin Users page, across all applicants: how many there are and how
 * many joined this week, how many signed in during the last 24 hours (lastLoginAt), how many are applying to
 * at least one school, and their average preparation readiness. Also, for the plans: how many
 * applicants are on each plan now, how many paid plans end in the next 30 days, and how many of
 * each single service have been bought.
 */
export async function adminStats(now = new Date()) {
  const prisma = getPrisma();
  const applicant = { role: "user" } as const;
  const serviceIds = Object.keys(SERVICES) as ServiceId[];
  const [
    applicants,
    newThisWeek,
    signedInToday,
    applying,
    profiles,
    paid,
    endingSoon,
    bought,
  ] = await Promise.all([
    prisma.user.count({ where: applicant }),
    prisma.user.count({
      where: {
        ...applicant,
        createdAt: { gte: new Date(now.getTime() - 7 * DAY_MS) },
      },
    }),
    prisma.user.count({
      where: {
        ...applicant,
        lastLoginAt: { gte: new Date(now.getTime() - DAY_MS) },
      },
    }),
    prisma.user.count({
      where: { ...applicant, appliedSchools: { some: {} } },
    }),
    prisma.user.findMany({ where: applicant, select: profileSelect }),
    // Paid plans still running; everyone else is on Free.
    prisma.user.groupBy({
      by: ["plan"],
      where: {
        ...applicant,
        plan: { not: "free" },
        planExpiresAt: { gt: now },
      },
      _count: { _all: true },
    }),
    // Paid plans that end within the next 30 days.
    prisma.user.count({
      where: {
        ...applicant,
        plan: { not: "free" },
        planExpiresAt: { gt: now, lte: new Date(now.getTime() + 30 * DAY_MS) },
      },
    }),
    // Single services bought by applicants, of each kind.
    prisma.purchase.groupBy({
      by: ["item"],
      where: { item: { in: serviceIds }, user: applicant },
      _count: { _all: true },
    }),
  ]);
  const services = Object.fromEntries(
    serviceIds.map((id) => [id, 0]),
  ) as Record<ServiceId, number>;
  for (const row of bought) services[row.item as ServiceId] = row._count._all;
  const plans: Record<Plan, number> = {
    free: 0,
    monthly: 0,
    yearly: 0,
    pro: 0,
    premium: 0,
  };
  for (const row of paid) plans[row.plan] = row._count._all;
  plans.free = applicants - paid.reduce((sum, row) => sum + row._count._all, 0);
  const averageReadiness = profiles.length
    ? Math.round(
        profiles.reduce((sum, p) => sum + preparationReadiness(p).percent, 0) /
          profiles.length,
      )
    : 0;
  return {
    applicants,
    newThisWeek,
    signedInToday,
    applying,
    averageReadiness,
    plans,
    endingSoon,
    services,
  };
}

/** Who an account belongs to, for the account actions; null if there is no such account. */
export async function accountSummary(id: string) {
  return getPrisma().user.findUnique({
    where: { id },
    select: {
      id: true,
      role: true,
      firstName: true,
      lastName: true,
      email: true,
      suspendedAt: true,
      emailVerifiedAt: true,
      deletionRequestedAt: true,
    },
  });
}

/**
 * Gives an account a new role (user, admin or one of the instructors) and signs it out
 * everywhere, so the next sign-in starts with the new role (its pages and session length).
 * Their profile and applications are kept either way. A former admin who gets a non-staff role
 * counts as verified: a super admin set up that email.
 */
export async function changeRole(id: string, role: AssignableRole) {
  const prisma = getPrisma();
  const verified = await prisma.user.findUnique({
    where: { id },
    select: { emailVerifiedAt: true },
  });
  await prisma.$transaction([
    prisma.user.update({
      where: { id },
      data: {
        role,
        ...(role !== "admin" && !verified?.emailVerifiedAt
          ? { emailVerifiedAt: new Date() }
          : {}),
      },
    }),
    prisma.session.deleteMany({ where: { userId: id } }),
  ]);
}

/** Blocks sign-in and ends every session of the account. */
export async function suspendAccount(id: string) {
  const prisma = getPrisma();
  await prisma.$transaction([
    prisma.user.update({ where: { id }, data: { suspendedAt: new Date() } }),
    prisma.session.deleteMany({ where: { userId: id } }),
  ]);
}

export async function reactivateAccount(id: string) {
  await getPrisma().user.update({
    where: { id },
    data: { suspendedAt: null },
  });
}

/** Sets a new password and ends every session, so only the new password works. */
export async function resetPassword(id: string, password: string) {
  const prisma = getPrisma();
  const passwordHash = await hashPassword(password);
  await prisma.$transaction([
    prisma.user.update({
      where: { id },
      data: { passwordHash, signInLockedAt: null },
    }),
    prisma.session.deleteMany({ where: { userId: id } }),
  ]);
}

/** Lets an account locked by failed sign-ins use its password again. */
export async function unlockAccount(id: string) {
  await getPrisma().user.update({
    where: { id },
    data: { signInLockedAt: null },
  });
}

/**
 * Deletes the account and everything that belongs to it. For an applicant or instructor, their
 * name and email are also removed from the activity log (staff keep theirs, as a record of who did what).
 */
export async function deleteAccount(account: {
  id: string;
  email: string;
  role: Role;
}) {
  const { id } = account;
  const prisma = getPrisma();
  await prisma.$transaction([
    ...(isPerson(account.role) ? eraseFromActivityLog(prisma, account) : []),
    prisma.session.deleteMany({ where: { userId: id } }),
    prisma.savedSchool.deleteMany({ where: { userId: id } }),
    prisma.appliedSchool.deleteMany({ where: { userId: id } }),
    prisma.interviewPrepProgress.deleteMany({ where: { userId: id } }),
    // Why they unsubscribed stays in the counts, without their own words.
    prisma.emailUnsubscribe.updateMany({
      where: { userId: id },
      data: { note: null },
    }),
    prisma.user.delete({ where: { id } }),
  ]);
}
