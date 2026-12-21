/**
 * What the Free plan can use. Free is for trying DentiVara: the first 5 schools (by name) in
 * full, 2 saved and 2 tracked schools, the first two requirement steps and the first two
 * interview and bench test items. Paid plans and staff accounts have everything.
 */
import type { Response } from "express";
import type { Plan, Role } from "../generated/prisma/client.js";
import { getPrisma } from "../db.js";
import { BENCH_ITEM_IDS, QUESTION_TYPE_IDS } from "../interview/types.js";

export const FREE_LIMITS = {
  /** Schools shown in full (the first ones by name); the rest show only their name and place. */
  schools: 5,
  saved: 2,
  tracked: 2,
} as const;

/** Interview and bench test items a Free account can tick (the rest are samples). */
export const FREE_PREP_ITEMS: readonly string[] = [
  ...QUESTION_TYPE_IDS.slice(0, 2),
  ...BENCH_ITEM_IDS.slice(0, 2),
];

/**
 * My Requirements fields Free can't change: TOEFL, credential evaluation and documents.
 * DENTPIN / CAAPID and board exams stay open.
 */
export const PAID_PROFILE_FIELDS: readonly string[] = [
  "toeflStatus",
  "toeflIbtScore",
  "toeflBandScore",
  "caapidToefl",
  "eceStatus",
  "eceGpa",
  "wesStatus",
  "wesGpa",
  "caapidCredential",
  "resumeStatus",
  "sopStatus",
  "lettersCount",
  "caapidDocuments",
];

/** The plan in use: a plan past its end date counts as Free. */
export function effectivePlan(
  plan: Plan,
  expiresAt: Date | null,
  now = new Date(),
): Plan {
  if (plan === "free" || !expiresAt || expiresAt.getTime() <= now.getTime()) {
    return "free";
  }
  return plan;
}

/** True for an applicant on the Free plan (staff and paid plans have no limits). */
export function onFreePlan(user: { role: Role; plan: Plan }): boolean {
  return user.role === "user" && user.plan === "free";
}

/** The answer when Free reaches a paid feature: 402 { error, code: "upgrade_required" }. */
export function upgradeRequired(
  res: Response,
  error: string,
  extra: Record<string, unknown> = {},
) {
  res.status(402).json({ error, code: "upgrade_required", ...extra });
}

/** Said when Free opens a school outside its 5. */
export const LOCKED_SCHOOL =
  "This school is part of the paid plans. Upgrade to see its full details.";

/**
 * Whether Free may add this school to a list that already holds `count` schools (`has`: it is
 * already there, so adding again changes nothing). Answers 402 and returns false when not.
 */
export async function freeCanAdd(
  res: Response,
  slug: string,
  {
    count,
    has,
    limit,
    what,
  }: { count: number; has: boolean; limit: number; what: string },
): Promise<boolean> {
  if (has) return true;
  if (!(await freeSchoolSlugs()).has(slug)) {
    upgradeRequired(res, LOCKED_SCHOOL);
    return false;
  }
  if (count >= limit) {
    upgradeRequired(
      res,
      `The Free plan can ${what} up to ${limit} schools. Upgrade to add more.`,
    );
    return false;
  }
  return true;
}

/** Slugs of the schools Free sees in full: the first FREE_LIMITS.schools by name. */
export async function freeSchoolSlugs(): Promise<Set<string>> {
  const rows = await getPrisma().dentalSchool.findMany({
    orderBy: { name: "asc" },
    take: FREE_LIMITS.schools,
    select: { slug: true },
  });
  return new Set(rows.map((row) => row.slug));
}

/** School card fields that are the paid part: hidden (empty) on locked schools. */
const PAID_SUMMARY_FIELDS = [
  "programDuration",
  "tuitionFees",
  "internationalDentistProgram",
  "programName",
  "acceptsInternational",
  "deadlineDate",
  "classStart",
] as const;

/**
 * A school card for Free: unchanged for the open schools; for the others only the name and place
 * remain, with `locked: true`.
 */
export function maskSchool<S extends { slug: string }>(
  school: S,
  open: Set<string>,
): S & { locked?: true } {
  if (open.has(school.slug)) return school;
  const masked: Record<string, unknown> = { ...school, locked: true };
  for (const field of PAID_SUMMARY_FIELDS) {
    if (field in masked) masked[field] = "";
  }
  return masked as S & { locked: true };
}
