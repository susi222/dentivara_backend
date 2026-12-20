/**
 * Interview readiness: the six interview question types on the Interview prep page, and the
 * score worked out from the ones the user has marked as ready. Each type is an equal share.
 * The bench test checklist on the same page has its own score: its tasks, plus the required bench
 * test prep course, which counts double (done: full, in progress: half).
 *
 * The ids must match QUESTION_TYPES and BENCH_ITEMS in frontend/src/content/interview-prep.ts.
 * To add an item, add its id here and its content there; the database needs no migration.
 */
export const QUESTION_TYPE_IDS = [
  "personal",
  "behavioural",
  "situational",
  "clinical",
  "policy",
  "your-questions",
] as const;

/** The bench test checklist: the common tasks, then a full timed mock. */
export const BENCH_ITEM_IDS = [
  "bench-class2-prep",
  "bench-class3-prep",
  "bench-crown-prep",
  "bench-restorations",
  "bench-rubber-dam",
  "bench-timed-mock",
] as const;

/** The required bench test prep course: not done, in progress or done. */
export const BENCH_COURSE_STATUSES = [
  "not_done",
  "in_progress",
  "done",
] as const;
export type BenchCourseStatus = (typeof BENCH_COURSE_STATUSES)[number];

/**
 * How the course is stored: one InterviewPrepProgress row with one of these ids (none: not done).
 * The two never exist together.
 */
export const BENCH_COURSE_IDS = {
  done: "bench-course",
  in_progress: "bench-course-in-progress",
} as const;

/** The course weighs as much as this many tasks in the bench score. */
const COURSE_WEIGHT = 2;

export type QuestionTypeId = (typeof QUESTION_TYPE_IDS)[number];
export type BenchItemId = (typeof BENCH_ITEM_IDS)[number];
/** Anything the user can tick on the Interview prep page. */
export type PrepItemId = QuestionTypeId | BenchItemId;

export function isQuestionType(value: string): value is QuestionTypeId {
  return (QUESTION_TYPE_IDS as readonly string[]).includes(value);
}

export function isPrepItem(value: string): value is PrepItemId {
  return (
    isQuestionType(value) ||
    (BENCH_ITEM_IDS as readonly string[]).includes(value)
  );
}

export type Checklist<Id extends string> = {
  /** 0-100, rounded. */
  percent: number;
  /** The items ticked, in page order. */
  ready: Id[];
  total: number;
};

export type InterviewReadiness = Checklist<QuestionTypeId> & {
  /** The tasks ticked (ready, total) and the course; percent counts both. */
  bench: Checklist<BenchItemId> & { course: BenchCourseStatus };
};

function checklist<Id extends string>(
  ids: readonly Id[],
  stored: string[],
): Checklist<Id> {
  const ready = ids.filter((id) => stored.includes(id));
  return {
    percent: Math.round((ready.length / ids.length) * 100),
    ready,
    total: ids.length,
  };
}

/**
 * The scores from the stored items. Ids no longer in either list (an item that was removed) are
 * ignored, so they never count towards a score.
 */
export function interviewReadiness(stored: string[]): InterviewReadiness {
  const tasks = checklist(BENCH_ITEM_IDS, stored);
  const course = benchCourseStatus(stored);
  const courseScore =
    course === "done"
      ? COURSE_WEIGHT
      : course === "in_progress"
        ? COURSE_WEIGHT / 2
        : 0;
  return {
    ...checklist(QUESTION_TYPE_IDS, stored),
    bench: {
      ...tasks,
      course,
      percent: Math.round(
        ((tasks.ready.length + courseScore) /
          (BENCH_ITEM_IDS.length + COURSE_WEIGHT)) *
          100,
      ),
    },
  };
}

/** The course's status from the stored rows (done wins if both were ever stored). */
export function benchCourseStatus(stored: string[]): BenchCourseStatus {
  if (stored.includes(BENCH_COURSE_IDS.done)) return "done";
  if (stored.includes(BENCH_COURSE_IDS.in_progress)) return "in_progress";
  return "not_done";
}
