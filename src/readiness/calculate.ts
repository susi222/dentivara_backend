/**
 * Readiness status: how far an applicant is through the BDS-to-DDS admission process, as a
 * percentage. Calculated from the profile (and, for one school, that school's requirements and
 * the application's steps) whenever it is shown; nothing here is stored.
 *
 * Steps follow the typical process and are weighted by effort, so that each screen adds up to
 * 100 and every step's weight is its real share of the score:
 *   Overall readiness (100): DENTPIN and CAAPID account 10, board exam 30, TOEFL 15,
 *                     credential evaluation 15, documents 20 (resume, statement and letters a
 *                     third each), CAAPID review 10 (a quarter per section)
 *   One school (100):  those requirements scaled to 60 (6, 18, 9, 9, 12, 6), plus the
 *                     application (40): applied + fees 10, invite 5, interview prep 4, mock
 *                     interview 4, bench test prep 4, bench test mock 4, interview + bench test
 *                     attended 9
 * A school marked as having no bench test leaves out the two bench steps (that school's total
 * is then 92, still shown as a percentage). The decision (accepted / waitlisted / rejected) is
 * an outcome, reported alongside.
 */
import type {
  AppliedSchool,
  DentalSchool,
  User,
} from "../generated/prisma/client.js";
import {
  boardRequirement,
  credentialRequirement,
  DEFAULT_LETTERS,
  lettersRequired,
  toeflRequirement,
} from "./requirements.js";

export type ProfileInput = Pick<
  User,
  | "inbdeStatus"
  | "nbdePassed"
  | "datPassed"
  | "toeflStatus"
  | "toeflIbtScore"
  | "toeflBandScore"
  | "eceStatus"
  | "eceGpa"
  | "wesStatus"
  | "wesGpa"
  | "resumeStatus"
  | "sopStatus"
  | "lettersCount"
  | "dentpinObtained"
  | "caapidAccountCreated"
  | "caapidBoard"
  | "caapidToefl"
  | "caapidCredential"
  | "caapidDocuments"
>;

export type SchoolInput = Pick<
  DentalSchool,
  | "boardExam"
  | "toeflMinimum"
  | "credentialEvaluation"
  | "lettersOfRecommendation"
>;

export type ApplicationInput = Pick<
  AppliedSchool,
  | "submitted"
  | "invited"
  | "interviewPrep"
  | "mockInterview"
  | "benchPrep"
  | "benchMock"
  | "interviewAttended"
  | "noBenchTest"
  | "decision"
>;

/** done: complete; in_progress: started or partly done; todo: not started; not_met: done but
 *  short of what this school asks for (e.g. TOEFL below its minimum). */
export type StepState = "done" | "in_progress" | "todo" | "not_met";

export type ReadinessStep = {
  key: string;
  label: string;
  group: "preparation" | "application";
  weight: number;
  /** Points earned out of `weight` (partial for documents). */
  earned: number;
  state: StepState;
  /** A short explanation, e.g. "Your iBT 92 meets this school's 90 minimum." */
  note: string | null;
};

export type Readiness = {
  /** 0-100, rounded. */
  percent: number;
  steps: ReadinessStep[];
  /** Label of the first step that is not done, or null when everything is done. */
  nextStep: string | null;
  decision: ApplicationInput["decision"] | null;
};

const EXAM_PROGRESS: Record<string, string> = {
  preparing: "Preparing",
  scheduled: "Exam scheduled",
};

/** Each requirement's share of overall readiness (they add up to 100). */
export const WEIGHTS = {
  accounts: 10,
  board: 30,
  toefl: 15,
  credential: 15,
  documents: 20,
  caapid: 10,
} as const;

/** For one school, the requirements count for this share of 100; the application for the rest. */
export const SCHOOL_REQUIREMENTS_SHARE = 60;

function step(
  key: string,
  label: string,
  group: ReadinessStep["group"],
  weight: number,
  state: StepState,
  note: string | null = null,
  earned = state === "done" ? weight : 0,
): ReadinessStep {
  return { key, label, group, weight, earned, state, note };
}

/**
 * The first step of every application: a DENTPIN from the ADA (needed to book the iNBDE and to
 * apply) and an account in ADEA CAAPID. Half the step each.
 */
function accountsStep(p: ProfileInput): ReadinessStep {
  const have = [p.dentpinObtained, p.caapidAccountCreated].filter(Boolean);
  const state: StepState =
    have.length === 2 ? "done" : have.length === 1 ? "in_progress" : "todo";
  const note =
    have.length === 2
      ? "You have a DENTPIN and a CAAPID account."
      : p.dentpinObtained
        ? "DENTPIN done · Still to do: create your CAAPID account."
        : p.caapidAccountCreated
          ? "CAAPID account done · Still to do: get your DENTPIN."
          : "Get your DENTPIN from the ADA first, then create your CAAPID account.";
  return step(
    "accounts",
    "DENTPIN and CAAPID account",
    "preparation",
    WEIGHTS.accounts,
    state,
    note,
    (WEIGHTS.accounts / 2) * have.length,
  );
}

function boardStep(p: ProfileInput, school: SchoolInput | null): ReadinessStep {
  const label = "Board exam (iNBDE)";
  const req = school ? boardRequirement(school.boardExam) : null;
  if (req?.requiresDat) {
    return p.datPassed
      ? step(
          "board",
          "Board exam (DAT)",
          "preparation",
          WEIGHTS.board,
          "done",
          "This school requires the DAT.",
        )
      : step(
          "board",
          "Board exam (DAT)",
          "preparation",
          WEIGHTS.board,
          "todo",
          "This school requires the DAT; the iNBDE alone is not enough.",
        );
  }
  if (p.inbdeStatus === "done")
    return step(
      "board",
      label,
      "preparation",
      WEIGHTS.board,
      "done",
      "iNBDE passed.",
    );
  if (p.nbdePassed) {
    return req && !req.acceptsNbde
      ? step(
          "board",
          label,
          "preparation",
          WEIGHTS.board,
          "not_met",
          "This school asks for the iNBDE; NBDE Part I and II may not be accepted.",
        )
      : step(
          "board",
          label,
          "preparation",
          WEIGHTS.board,
          "done",
          "NBDE Part I and II passed.",
        );
  }
  const progress = EXAM_PROGRESS[p.inbdeStatus];
  return step(
    "board",
    label,
    "preparation",
    WEIGHTS.board,
    progress ? "in_progress" : "todo",
    progress ?? null,
  );
}

function toeflStep(p: ProfileInput, school: SchoolInput | null): ReadinessStep {
  const label = "TOEFL";
  if (p.toeflStatus !== "done") {
    const progress = EXAM_PROGRESS[p.toeflStatus];
    return step(
      "toefl",
      label,
      "preparation",
      WEIGHTS.toefl,
      progress ? "in_progress" : "todo",
      progress ?? null,
    );
  }
  const yours =
    p.toeflIbtScore != null
      ? `iBT ${p.toeflIbtScore}`
      : p.toeflBandScore != null
        ? `band ${p.toeflBandScore}`
        : null;
  // Taken but no score yet: counts once the score is entered (as on the Profile page).
  if (!yours) {
    return step(
      "toefl",
      label,
      "preparation",
      WEIGHTS.toefl,
      "in_progress",
      "Taken: add your score to count it.",
    );
  }
  if (!school)
    return step(
      "toefl",
      label,
      "preparation",
      WEIGHTS.toefl,
      "done",
      `Taken (${yours}).`,
    );

  const req = toeflRequirement(school.toeflMinimum);
  if (!req.published) {
    return step(
      "toefl",
      label,
      "preparation",
      WEIGHTS.toefl,
      "done",
      "This school does not publish a TOEFL minimum; confirm with the school.",
    );
  }
  if (req.minIbt == null && req.minBand == null) {
    return step(
      "toefl",
      label,
      "preparation",
      WEIGHTS.toefl,
      "done",
      "No fixed minimum published.",
    );
  }
  // Compare on whichever scale both the applicant and the school have.
  const level = req.preferred ? "preferred" : "minimum";
  const below = (yours: string, theirs: string) =>
    req.preferred
      ? step(
          "toefl",
          label,
          "preparation",
          WEIGHTS.toefl,
          "done",
          `Your ${yours} is below this school's preferred ${theirs}; lower scores are considered.`,
        )
      : step(
          "toefl",
          label,
          "preparation",
          WEIGHTS.toefl,
          "not_met",
          `Your ${yours} is below this school's ${theirs} minimum.`,
        );
  if (p.toeflIbtScore != null && req.minIbt != null) {
    return p.toeflIbtScore >= req.minIbt
      ? step(
          "toefl",
          label,
          "preparation",
          WEIGHTS.toefl,
          "done",
          `Your iBT ${p.toeflIbtScore} meets this school's ${req.minIbt} ${level}.`,
        )
      : below(`iBT ${p.toeflIbtScore}`, `${req.minIbt}`);
  }
  if (p.toeflBandScore != null && req.minBand != null) {
    return p.toeflBandScore >= req.minBand
      ? step(
          "toefl",
          label,
          "preparation",
          WEIGHTS.toefl,
          "done",
          `Your band ${p.toeflBandScore} meets this school's ${req.minBand} ${level}.`,
        )
      : below(`band ${p.toeflBandScore}`, `${req.minBand}`);
  }
  const minimum =
    req.minIbt != null
      ? `${req.minIbt} iBT`
      : `${req.minBand} on the new scale`;
  return step(
    "toefl",
    label,
    "preparation",
    WEIGHTS.toefl,
    "done",
    yours
      ? `This school's ${level} is ${minimum}; compare it with your ${yours}.`
      : `Add your score to compare it with this school's ${minimum} ${level}.`,
  );
}

type Evaluation = {
  name: "ECE" | "WES";
  status: ProfileInput["eceStatus"];
  gpa: number | null;
};

const list = (names: string[]) => names.join(" and ");

/**
 * Credential evaluation. ECE and WES are tracked separately; for a school, only the services it
 * accepts count ("ECE only" ignores WES), and the best GPA among them is compared with its minimum.
 */
function credentialStep(
  p: ProfileInput,
  school: SchoolInput | null,
): ReadinessStep {
  const label = "Credential evaluation";
  const evaluations: Evaluation[] = [
    { name: "ECE", status: p.eceStatus, gpa: p.eceGpa },
    { name: "WES", status: p.wesStatus, gpa: p.wesGpa },
  ];
  const completed = evaluations.filter((e) => e.status === "completed");
  const inProgress = evaluations.filter((e) => e.status === "in_progress");
  const describe = (e: Evaluation) =>
    e.gpa != null ? `${e.name} (GPA ${e.gpa})` : e.name;

  if (!school) {
    if (completed.length > 0) {
      return step(
        "credential",
        label,
        "preparation",
        WEIGHTS.credential,
        "done",
        `Completed: ${list(completed.map(describe))}.`,
      );
    }
    if (inProgress.length > 0) {
      return step(
        "credential",
        label,
        "preparation",
        WEIGHTS.credential,
        "in_progress",
        `${list(inProgress.map((e) => e.name))} in progress.`,
      );
    }
    return step("credential", label, "preparation", WEIGHTS.credential, "todo");
  }

  const req = credentialRequirement(school.credentialEvaluation);
  const accepted = (e: Evaluation) =>
    req.accepts === "any" || req.accepts.includes(e.name);
  const acceptedDone = completed.filter(accepted);
  const only = req.accepts === "any" ? null : req.accepts.join(" or ");

  if (acceptedDone.length > 0) {
    const gpas = acceptedDone
      .map((e) => e.gpa)
      .filter((g): g is number => g != null);
    const best = gpas.length > 0 ? Math.max(...gpas) : null;
    if (req.minGpa != null && best != null && best < req.minGpa) {
      return step(
        "credential",
        label,
        "preparation",
        WEIGHTS.credential,
        "not_met",
        `Your U.S. GPA ${best} is below this school's ${req.minGpa} minimum.`,
      );
    }
    const notes: string[] = [];
    if (only) notes.push(`Accepts ${only}.`);
    if (req.minGpa != null) {
      notes.push(
        best != null
          ? `Your GPA ${best} meets the ${req.minGpa} minimum.`
          : `Minimum GPA ${req.minGpa}; add yours to compare.`,
      );
    }
    return step(
      "credential",
      label,
      "preparation",
      WEIGHTS.credential,
      "done",
      notes.join(" ") || `Completed: ${list(acceptedDone.map((e) => e.name))}.`,
    );
  }

  const acceptedStarted = inProgress.filter(accepted);
  if (acceptedStarted.length > 0) {
    return step(
      "credential",
      label,
      "preparation",
      WEIGHTS.credential,
      "in_progress",
      `${list(acceptedStarted.map((e) => e.name))} in progress${only ? ` (this school accepts ${only} only)` : ""}.`,
    );
  }
  if (completed.length > 0 || inProgress.length > 0) {
    // Only evaluations this school doesn't accept.
    const theirs = [...completed, ...inProgress].map((e) => e.name);
    return step(
      "credential",
      label,
      "preparation",
      WEIGHTS.credential,
      "not_met",
      completed.length > 0
        ? `This school accepts ${only} only; yours is from ${list(completed.map((e) => e.name))}.`
        : `This school accepts ${only} only; your ${list(theirs)} evaluation won't count here.`,
    );
  }
  return step(
    "credential",
    label,
    "preparation",
    WEIGHTS.credential,
    "todo",
    only ? `This school accepts ${only} only.` : null,
  );
}

const DOC_LABEL = {
  not_started: "not started",
  drafting: "drafting",
  reviewed: "reviewed",
} as const;

function documentsStep(
  p: ProfileInput,
  school: SchoolInput | null,
): ReadinessStep {
  const needed = school
    ? lettersRequired(school.lettersOfRecommendation)
    : DEFAULT_LETTERS;
  const letters = Math.min(p.lettersCount, needed);
  // A third each for the resume, the statement and the letters (shared out per letter).
  const parts =
    (p.resumeStatus === "reviewed" ? 1 : 0) +
    (p.sopStatus === "reviewed" ? 1 : 0) +
    letters / needed;
  const earned = (WEIGHTS.documents * parts) / 3;
  const started =
    p.resumeStatus !== "not_started" ||
    p.sopStatus !== "not_started" ||
    p.lettersCount > 0;
  const state: StepState =
    parts >= 3 ? "done" : started ? "in_progress" : "todo";
  const note = `Resume ${DOC_LABEL[p.resumeStatus]} · Statement ${DOC_LABEL[p.sopStatus]} · Letters ${letters} of ${needed}`;
  return step(
    "documents",
    "Documents (resume, statement, letters)",
    "preparation",
    WEIGHTS.documents,
    state,
    note,
    earned,
  );
}

const CAAPID_SECTIONS = [
  { key: "caapidBoard", name: "Board exams" },
  { key: "caapidToefl", name: "TOEFL" },
  { key: "caapidCredential", name: "Credential evaluation" },
  { key: "caapidDocuments", name: "Documents" },
] as const;

/** Each profile section entered and checked in the CAAPID application: a quarter of the step each. */
function caapidStep(p: ProfileInput): ReadinessStep {
  const checked = CAAPID_SECTIONS.filter((c) => p[c.key]);
  const missing = CAAPID_SECTIONS.filter((c) => !p[c.key]);
  const state: StepState =
    missing.length === 0 ? "done" : checked.length > 0 ? "in_progress" : "todo";
  const note =
    missing.length === 0
      ? "Every section is checked in CAAPID."
      : checked.length === 0
        ? "Check each section of your profile against your CAAPID application."
        : `Checked: ${checked.map((c) => c.name).join(", ")} · Still to check: ${missing.map((c) => c.name).join(", ")}`;
  return step(
    "caapid",
    "Checked in your CAAPID application",
    "preparation",
    WEIGHTS.caapid,
    state,
    note,
    (WEIGHTS.caapid * checked.length) / CAAPID_SECTIONS.length,
  );
}

const APPLICATION_STEPS: {
  key: keyof Omit<ApplicationInput, "decision" | "noBenchTest">;
  label: string;
  weight: number;
}[] = [
  { key: "submitted", label: "Applied in CAAPID + fees paid", weight: 10 },
  { key: "invited", label: "Interview invite received", weight: 5 },
  { key: "interviewPrep", label: "Interview preparation", weight: 4 },
  { key: "mockInterview", label: "Mock interview", weight: 4 },
  { key: "benchPrep", label: "Bench test preparation", weight: 4 },
  { key: "benchMock", label: "Bench test mock", weight: 4 },
  {
    key: "interviewAttended",
    label: "Interview + bench test attended",
    weight: 9,
  },
];

/** The application steps, in order, with their labels (for the "My applications" checklist). */
export const applicationStepDefinitions = APPLICATION_STEPS.map(
  ({ key, label }) => ({ key, label }),
);

function summarize(
  steps: ReadinessStep[],
  decision: Readiness["decision"],
): Readiness {
  const total = steps.reduce((sum, s) => sum + s.weight, 0);
  const earned = steps.reduce((sum, s) => sum + s.earned, 0);
  return {
    percent: Math.round((earned / total) * 100),
    steps,
    nextStep: steps.find((s) => s.state !== "done")?.label ?? null,
    decision,
  };
}

function preparationSteps(
  p: ProfileInput,
  school: SchoolInput | null,
): ReadinessStep[] {
  return [
    accountsStep(p),
    boardStep(p, school),
    toeflStep(p, school),
    credentialStep(p, school),
    documentsStep(p, school),
    caapidStep(p),
  ];
}

/** Overall preparation, independent of any school (the Profile page). */
export function preparationReadiness(profile: ProfileInput): Readiness {
  return summarize(preparationSteps(profile, null), null);
}

/**
 * Readiness for one school: preparation judged against that school's requirements, plus the
 * application steps (all to do when the applicant has not added the school to applications).
 */
export function schoolReadiness(
  profile: ProfileInput,
  school: SchoolInput,
  application: ApplicationInput | null,
): Readiness {
  const scale = SCHOOL_REQUIREMENTS_SHARE / 100;
  const steps = [
    // The requirements count for 60 of the school's 100.
    ...preparationSteps(profile, school).map((s) => ({
      ...s,
      weight: s.weight * scale,
      earned: s.earned * scale,
    })),
    // A school without a bench test has no bench steps, and the last step is the interview.
    ...APPLICATION_STEPS.filter(
      ({ key }) =>
        !application?.noBenchTest ||
        (key !== "benchPrep" && key !== "benchMock"),
    ).map(({ key, label, weight }) =>
      step(
        key,
        application?.noBenchTest && key === "interviewAttended"
          ? "Interview attended"
          : label,
        "application",
        weight,
        application?.[key] ? "done" : "todo",
      ),
    ),
  ];
  return summarize(steps, application?.decision ?? null);
}
