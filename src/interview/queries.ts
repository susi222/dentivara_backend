import { getPrisma } from "../db.js";
import {
  BENCH_COURSE_IDS,
  interviewReadiness,
  type BenchCourseStatus,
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

/**
 * Sets the bench test prep course to not done, in progress or done: removes its other row and
 * adds the one for the new status, in one transaction. Returns the new readiness.
 */
export async function setBenchCourse(
  userId: string,
  status: BenchCourseStatus,
): Promise<InterviewReadiness> {
  const prisma = getPrisma();
  const keep = status === "not_done" ? null : BENCH_COURSE_IDS[status];
  await prisma.$transaction([
    prisma.interviewPrepProgress.deleteMany({
      where: {
        userId,
        questionType: {
          in: Object.values(BENCH_COURSE_IDS).filter((id) => id !== keep),
        },
      },
    }),
    ...(keep
      ? [
          prisma.interviewPrepProgress.createMany({
            data: [{ userId, questionType: keep }],
            skipDuplicates: true,
          }),
        ]
      : []),
  ]);
  return getInterviewReadiness(userId);
}
