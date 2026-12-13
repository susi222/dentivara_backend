import { getPrisma } from "../db.js";
import {
  interviewReadiness,
  type InterviewReadiness,
  type PrepItemId,
} from "./types.js";

/** The user's interview readiness: the question types and bench test items ticked, and the scores. */
export async function getInterviewReadiness(
  userId: string,
): Promise<InterviewReadiness> {
  const rows = await getPrisma().interviewPrepProgress.findMany({
    where: { userId },
    select: { questionType: true },
  });
  return interviewReadiness(rows.map((r) => r.questionType));
}

/**
 * Marks a question type or bench test item as ready (adds its row) or not (removes it).
 * Repeating either changes nothing. Returns the new readiness.
 */
export async function setQuestionTypeReady(
  userId: string,
  questionType: PrepItemId,
  ready: boolean,
): Promise<InterviewReadiness> {
  const prisma = getPrisma();
  if (ready) {
    // Not an upsert: two requests at the same instant must both succeed (see saveSchool).
    await prisma.interviewPrepProgress.createMany({
      data: [{ userId, questionType }],
      skipDuplicates: true,
    });
  } else {
    await prisma.interviewPrepProgress.deleteMany({
      where: { userId, questionType },
    });
  }
  return getInterviewReadiness(userId);
}
