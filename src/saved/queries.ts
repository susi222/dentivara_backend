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
  await prisma.savedSchool.upsert({
    where: { userId_schoolId: { userId, schoolId: school.id } },
    create: { userId, schoolId: school.id },
    update: {},
  });
  return true;
}

/** Removes a school from the user's saved schools (no error if it was not saved). */
export async function unsaveSchool(userId: string, slug: string) {
  await getPrisma().savedSchool.deleteMany({
    where: { userId, school: { slug } },
  });
}
