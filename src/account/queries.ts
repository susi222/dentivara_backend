import { getPrisma } from "../db.js";
import { catalogItem } from "../plans/catalog.js";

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

  // One after another, not Promise.all: together they take five database connections per
  // download, and 30 people downloading at once used up every connection the database has.
  const saved = await prisma.savedSchool.findMany({
    where: { userId },
    select: { createdAt: true, school: { select: { name: true } } },
    orderBy: { createdAt: "asc" },
  });
  const applied = await prisma.appliedSchool.findMany({
    where: { userId },
    omit: { id: true, userId: true, schoolId: true },
    include: { school: { select: { name: true } } },
    orderBy: { createdAt: "asc" },
  });
  const prep = await prisma.interviewPrepProgress.findMany({
    where: { userId },
    select: { questionType: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  const purchases = await prisma.purchase.findMany({
    where: { userId },
    select: {
      item: true,
      priceCents: true,
      startsAt: true,
      expiresAt: true,
      endedAt: true,
      createdAt: true,
    },
    orderBy: { createdAt: "asc" },
  });
  const sessions = await prisma.session.findMany({
    where: { userId },
    select: { createdAt: true, expiresAt: true },
    orderBy: { createdAt: "asc" },
  });
  const activity = await prisma.auditLog.findMany({
    where: { OR: [{ actorId: userId }, { targetId: userId }] },
    select: { action: true, actorId: true, ip: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });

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
    purchases: purchases.map((row) => ({
      item: catalogItem(row.item)?.name ?? row.item,
      price: `$${(row.priceCents / 100).toFixed(2)}`,
      boughtAt: row.createdAt,
      startsAt: row.startsAt,
      expiresAt: row.expiresAt,
      endedAt: row.endedAt,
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
