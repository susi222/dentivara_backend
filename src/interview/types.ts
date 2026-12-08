/**
 * Interview readiness: the six interview question types on the Interview prep page, and the
 * score worked out from the ones the user has marked as ready. Each type is an equal share.
 * The bench test checklist on the same page has its own score, worked out the same way.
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
  bench: Checklist<BenchItemId>;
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
  return {
    ...checklist(QUESTION_TYPE_IDS, stored),
    bench: checklist(BENCH_ITEM_IDS, stored),
  };
}
