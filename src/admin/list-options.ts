import { z } from "zod";
import { PEOPLE_ROLES } from "../auth/roles.js";
import type { Prisma } from "../generated/prisma/client.js";

/** Users per page of the admin list. */
export const ADMIN_PAGE_SIZE = 20;

const EXAM_STATUSES = [
  "not_started",
  "preparing",
  "scheduled",
  "done",
] as const;

export const READINESS_RANGES = {
  "0-24": [0, 24],
  "25-49": [25, 49],
  "50-74": [50, 74],
  "75-100": [75, 100],
} as const;

export const USER_SORTS = [
  "newest",
  "oldest",
  "name",
  "readiness_high",
  "readiness_low",
  "last_active",
] as const;
export type UserSort = (typeof USER_SORTS)[number];

/** GET /api/admin/users query: search, filters, sort and page. */
export const userListQuery = z.object({
  q: z.string().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  state: z.string().max(40).optional(),
  readiness: z
    .enum(Object.keys(READINESS_RANGES) as [keyof typeof READINESS_RANGES])
    .optional(),
  inbde: z.enum(EXAM_STATUSES).optional(),
  toefl: z.enum(EXAM_STATUSES).optional(),
  applying: z.enum(["yes", "no"]).optional(),
  joined: z.enum(["7", "30", "90"]).optional(),
  status: z.enum(["active", "suspended", "closing"]).optional(),
  // The plan in force now; "paid" is any paid plan.
  plan: z
    .enum(["free", "paid", "monthly", "yearly", "pro", "premium"])
    .optional(),
  // Only this role (applicants or one kind of instructor); default: all of them.
  role: z.enum(PEOPLE_ROLES).optional(),
  sort: z.enum(USER_SORTS).optional(),
});
export type UserListOptions = z.infer<typeof userListQuery>;

const DAY_MS = 24 * 60 * 60 * 1000;

/** A search word found in the first name, last name or email (any case). */
function matchWord(word: string): Prisma.UserWhereInput[] {
  return [
    { firstName: { contains: word, mode: "insensitive" } },
    { lastName: { contains: word, mode: "insensitive" } },
    { email: { contains: word, mode: "insensitive" } },
  ];
}

/**
 * The digits of a search that looks like a phone number ("+1 201 555 0125", "2015550125"):
 * only digits, spaces, "+", "-", "." and brackets, with at least 4 digits. Otherwise null.
 */
export function phoneDigits(q: string | undefined): string | null {
  const value = q?.trim() ?? "";
  if (!/^[\d\s+().-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g, "");
  return digits.length >= 4 ? digits : null;
}

/** The filters the database can apply (everything except readiness, which is worked out). */
export function userWhere(
  options: UserListOptions,
  now = new Date(),
): Prisma.UserWhereInput {
  const phone = phoneDigits(options.q);
  const words = phone
    ? []
    : (options.q?.trim().split(/\s+/).filter(Boolean) ?? []);
  return {
    // Applicants and instructors: admin accounts are listed on the Admins page.
    role: options.role ?? { in: [...PEOPLE_ROLES] },
    // A phone number, with or without the country code, spaces or "+": matched on the stored
    // digits (User.phoneKey is "+" and the digits). Names and emails with those digits too.
    ...(phone && {
      OR: [...matchWord(phone), { phoneKey: { contains: phone } }],
    }),
    // Each word must match the first name, last name or email, so a full name
    // ("Priya Shah") finds the person too.
    ...(words.length === 1 && { OR: matchWord(words[0]) }),
    ...(words.length > 1 && {
      AND: words.map((word) => ({ OR: matchWord(word) })),
    }),
    ...(options.state && { state: options.state }),
    ...(options.inbde && { inbdeStatus: options.inbde }),
    ...(options.toefl && { toeflStatus: options.toefl }),
    ...(options.applying === "yes" && { appliedSchools: { some: {} } }),
    ...(options.applying === "no" && { appliedSchools: { none: {} } }),
    ...(options.status === "active" && {
      suspendedAt: null,
      deletionRequestedAt: null,
    }),
    ...(options.status === "suspended" && { suspendedAt: { not: null } }),
    // Closed by the applicant, waiting to be deleted for good.
    ...(options.status === "closing" && {
      deletionRequestedAt: { not: null },
    }),
    ...(options.plan && planWhere(options.plan, now)),
    ...(options.joined && {
      createdAt: {
        gte: new Date(now.getTime() - Number(options.joined) * DAY_MS),
      },
    }),
  };
}

/**
 * Users on a plan now. Free includes paid plans that have run out. Wrapped in AND so it never
 * replaces the search's OR.
 */
function planWhere(
  plan: NonNullable<UserListOptions["plan"]>,
  now: Date,
): Prisma.UserWhereInput {
  const running = { planExpiresAt: { gt: now } };
  if (plan === "free") {
    return {
      AND: [
        {
          OR: [
            { plan: "free" },
            { planExpiresAt: null },
            { planExpiresAt: { lte: now } },
          ],
        },
      ],
    };
  }
  if (plan === "paid") return { AND: [{ plan: { not: "free" }, ...running }] };
  return { AND: [{ plan, ...running }] };
}

type Sortable = {
  createdAt: Date;
  lastLoginAt: Date | null;
  profile: { firstName: string; lastName: string; email: string };
  readiness: { percent: number };
};

/**
 * The readiness filter, the sort and the page, applied to the users that passed the database
 * filters. Ties keep the newest first.
 */
export function pageOfUsers<T extends Sortable>(
  users: T[],
  options: UserListOptions,
): { users: T[]; total: number; page: number; pageSize: number } {
  const sorted = sortedUsers(users, options);
  const page = options.page ?? 1;
  const start = (page - 1) * ADMIN_PAGE_SIZE;
  return {
    users: sorted.slice(start, start + ADMIN_PAGE_SIZE),
    total: sorted.length,
    page,
    pageSize: ADMIN_PAGE_SIZE,
  };
}

/** The readiness filter and the sort, without paging (the download uses every row). */
export function sortedUsers<T extends Sortable>(
  users: T[],
  options: UserListOptions,
): T[] {
  const range = options.readiness ? READINESS_RANGES[options.readiness] : null;
  const matching = range
    ? users.filter(
        (u) =>
          u.readiness.percent >= range[0] && u.readiness.percent <= range[1],
      )
    : users;

  const newest = (a: T, b: T) => b.createdAt.getTime() - a.createdAt.getTime();
  const name = (u: T) =>
    `${u.profile.firstName} ${u.profile.lastName}`.trim().toLowerCase() ||
    u.profile.email;
  const compare: Record<UserSort, (a: T, b: T) => number> = {
    newest,
    oldest: (a, b) => -newest(a, b),
    name: (a, b) => name(a).localeCompare(name(b)) || newest(a, b),
    readiness_high: (a, b) =>
      b.readiness.percent - a.readiness.percent || newest(a, b),
    readiness_low: (a, b) =>
      a.readiness.percent - b.readiness.percent || newest(a, b),
    // Never signed in goes last.
    last_active: (a, b) =>
      (b.lastLoginAt?.getTime() ?? 0) - (a.lastLoginAt?.getTime() ?? 0) ||
      newest(a, b),
  };
  return [...matching].sort(compare[options.sort ?? "newest"]);
}
