import { phoneKey } from "../auth/phone.js";
import { getPrisma } from "../db.js";
import { preparationReadiness } from "../readiness/calculate.js";
import type { ProfileUpdate } from "./schema.js";
import { profileSelect } from "./select.js";

export { profileSelect };

/** Whether another account already uses this phone number. */
export async function phoneTaken(phone: string, exceptUserId?: string) {
  const owner = await getPrisma().user.findUnique({
    where: { phoneKey: phoneKey(phone) },
    select: { id: true },
  });
  return !!owner && owner.id !== exceptUserId;
}

/** The user's profile and overall preparation readiness, or null if the user is gone. */
export async function getProfile(userId: string) {
  const profile = await getPrisma().user.findUnique({
    where: { id: userId },
    select: profileSelect,
  });
  return profile ? { profile, readiness: preparationReadiness(profile) } : null;
}

type Statuses = {
  toeflStatus: string;
  eceStatus: string;
  wesStatus: string;
};

/**
 * Scores only make sense once the TOEFL is taken, and a GPA once its evaluation is completed:
 * otherwise they are cleared, so an old score can't stay behind after the status changes.
 */
export function withoutStaleScores(
  changes: ProfileUpdate,
  current: Statuses,
): ProfileUpdate {
  const next = { ...changes };
  if ((changes.toeflStatus ?? current.toeflStatus) !== "done") {
    next.toeflIbtScore = null;
    next.toeflBandScore = null;
  }
  if ((changes.eceStatus ?? current.eceStatus) !== "completed")
    next.eceGpa = null;
  if ((changes.wesStatus ?? current.wesStatus) !== "completed")
    next.wesGpa = null;
  return next;
}

export async function updateProfile(userId: string, changes: ProfileUpdate) {
  const prisma = getPrisma();
  const current = await prisma.user.findUnique({
    where: { id: userId },
    select: { toeflStatus: true, eceStatus: true, wesStatus: true },
  });
  const profile = await prisma.user.update({
    where: { id: userId },
    data: {
      ...(current ? withoutStaleScores(changes, current) : changes),
      ...(changes.phone && { phoneKey: phoneKey(changes.phone) }),
    },
    select: profileSelect,
  });
  return { profile, readiness: preparationReadiness(profile) };
}
