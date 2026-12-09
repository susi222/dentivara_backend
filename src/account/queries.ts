import { getPrisma } from "../db.js";

/**
 * Everything DentiVara stores about an applicant, for "Download my data" (GDPR / CCPA access
 * request). The password hash and session tokens are left out: they are secrets, not data the
 * user gave. Activity done by staff on the account (e.g. an admin viewing it) is listed without
 * the staff member's name.
 */
export async function exportMyData(userId: string) {
  const prisma = getPrisma();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    omit: { passwordHash: true },
  });
  if (!user) return null;

  const [saved, applied, prep, sessions, activity] = await Promise.all([
    prisma.savedSchool.findMany({
      where: { userId },
      select: { createdAt: true, school: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.appliedSchool.findMany({
      where: { userId },
      omit: { id: true, userId: true, schoolId: true },
      include: { school: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.interviewPrepProgress.findMany({
      where: { userId },
      select: { questionType: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.session.findMany({
      where: { userId },
      select: { createdAt: true, expiresAt: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.auditLog.findMany({
      where: { OR: [{ actorId: userId }, { targetId: userId }] },
      select: { action: true, actorId: true, ip: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  return {
    exportedAt: new Date().toISOString(),
    account: user,
    savedSchools: saved.map((row) => ({
      school: row.school.name,
      savedAt: row.createdAt,
    })),
    applications: applied.map(({ school, ...steps }) => ({
      school: school.name,
      ...steps,
    })),
    interviewPrep: prep.map((row) => ({
      item: row.questionType,
      tickedAt: row.createdAt,
    })),
    signIns: sessions.map((row) => ({
      startedAt: row.createdAt,
      expiresAt: row.expiresAt,
    })),
    activity: activity.map((row) => ({
      action: row.action,
      by: row.actorId === userId ? "you" : "DentiVara staff",
      ip: row.ip,
      at: row.createdAt,
    })),
  };
}
