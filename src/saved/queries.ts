import { getPrisma } from "../db.js";
import { summarySelect } from "../schools/queries.js";

/** The user's saved schools (card fields), most recently saved first. */
export async function listSavedSchools(userId: string) {
  const rows = await getPrisma().savedSchool.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    select: { school: { select: summarySelect } },
  });
  return rows.map((row) => row.school);
}

/**
 * Saves a school for the user. Saving it again changes nothing. Returns false when no school
 * has that slug.
 */
export async function saveSchool(
  userId: string,
  slug: string,
): Promise<boolean> {
  const prisma = getPrisma();
  const school = await prisma.dentalSchool.findUnique({
    where: { slug },
    select: { id: true },
  });
  if (!school) return false;
  // One INSERT … ON CONFLICT DO NOTHING: two requests at the same instant (a double click) both
  // succeed. An upsert reads first, so the second could fail on the unique index.
  await prisma.savedSchool.createMany({
    data: [{ userId, schoolId: school.id }],
    skipDuplicates: true,
  });
  return true;
}

/** Removes a school from the user's saved schools (no error if it was not saved). */
export async function unsaveSchool(userId: string, slug: string) {
  await getPrisma().savedSchool.deleteMany({
    where: { userId, school: { slug } },
  });
}
