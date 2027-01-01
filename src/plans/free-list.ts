import type { Response } from "express";
import { getPrisma } from "../db.js";
import {
  FREE_LIMITS,
  freeSchoolSlugs,
  LOCKED_SCHOOL,
  upgradeRequired,
} from "./access.js";

/** A Free user's lists that have a limit: saved schools and Apply & Track. */
export type FreeList = "saved" | "tracked";

/** What happened to a Free user's add. */
export type FreeAdd = "added" | "not_found" | "locked" | "full";

const LIMIT: Record<FreeList, number> = {
  saved: FREE_LIMITS.saved,
  tracked: FREE_LIMITS.tracked,
};

/**
 * Adds a school to a Free user's saved or tracked list, only while the list is under its limit.
 * Adding a school that is already there changes nothing and counts as added.
 *
 * The count and the insert run under a per-user lock (a Postgres advisory lock, released when
 * the transaction ends), so requests sent at the same instant are counted one after another:
 * 5 simultaneous saves add 2 and refuse 3. Without it every request counted before any insert
 * landed and all 5 were added (QA concurrency and plans reports, Dec 2026).
 *
 * The transaction uses only its own connection: a request waiting for the lock never needs a
 * second one from the small pool, so waiting requests cannot starve the one holding the lock.
 */
export async function addOnFree(
  list: FreeList,
  userId: string,
  slug: string,
): Promise<FreeAdd> {
  const prisma = getPrisma();
  const [school, open] = await Promise.all([
    prisma.dentalSchool.findUnique({ where: { slug }, select: { id: true } }),
    freeSchoolSlugs(),
  ]);
  if (!school) return "not_found";
  const schoolId = school.id;

  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${list}:${userId}`}))`;
      const rows =
        list === "saved"
          ? tx.savedSchool.findMany({
              where: { userId },
              select: { schoolId: true },
            })
          : tx.appliedSchool.findMany({
              where: { userId },
              select: { schoolId: true },
            });
      const held = (await rows).map((row) => row.schoolId);
      if (held.includes(schoolId)) return "added";
      if (!open.has(slug)) return "locked";
      if (held.length >= LIMIT[list]) return "full";
      const data = [{ userId, schoolId }];
      if (list === "saved") {
        await tx.savedSchool.createMany({ data, skipDuplicates: true });
      } else {
        await tx.appliedSchool.createMany({ data, skipDuplicates: true });
      }
      return "added";
    },
    // Simultaneous requests from one user wait their turn for the lock.
    { maxWait: 10_000, timeout: 10_000 },
  );
}

/**
 * Answers a Free add that did not happen: 404 for an unknown school, 402 for a school outside
 * Free's 5 or a full list. Returns true when the school was added and the route should go on.
 */
export function answerFreeAdd(
  res: Response,
  list: FreeList,
  result: FreeAdd,
): boolean {
  if (result === "added") return true;
  if (result === "not_found") {
    res.status(404).json({ error: "School not found." });
  } else if (result === "locked") {
    upgradeRequired(res, LOCKED_SCHOOL);
  } else {
    const what = list === "saved" ? "save" : "track";
    upgradeRequired(
      res,
      `The Free plan can ${what} up to ${LIMIT[list]} schools. Upgrade to add more.`,
    );
  }
  return false;
}
