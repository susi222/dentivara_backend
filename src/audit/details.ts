import type { ApplicationUpdate } from "../applications/queries.js";
import { getPrisma } from "../db.js";
import type { PrepItemId } from "../interview/types.js";
import type { ProfileUpdate } from "../profile/schema.js";

/*
 * The short "detail" line of an activity entry: what exactly a user did. Only names of things
 * (schools, profile sections, checklist items), never the values they entered (phone numbers,
 * scores), so the log holds no more personal data than it needs.
 */

const PROFILE_FIELDS: Record<keyof ProfileUpdate, string> = {
  firstName: "first name",
  lastName: "last name",
  phone: "phone",
  state: "state of residence",
  timeZone: "time zone",
  gender: "gender",
  inbdeStatus: "INBDE",
  nbdePassed: "NBDE",
  datPassed: "DAT",
  toeflStatus: "TOEFL",
  toeflIbtScore: "TOEFL iBT score",
  toeflBandScore: "TOEFL band score",
  eceStatus: "ECE evaluation",
  eceGpa: "ECE GPA",
  wesStatus: "WES evaluation",
  wesGpa: "WES GPA",
  resumeStatus: "resume",
  sopStatus: "statement of purpose",
  lettersCount: "recommendation letters",
  dentpinObtained: "DENTPIN",
  caapidAccountCreated: "CAAPID account",
  caapidBoard: "CAAPID board scores",
  caapidToefl: "CAAPID TOEFL",
  caapidCredential: "CAAPID credential evaluation",
  caapidDocuments: "CAAPID documents",
};

/** The profile fields a change touched, by name: ["phone", "TOEFL"]. */
export function profileFields(update: ProfileUpdate): string[] {
  return Object.keys(update).map(
    (key) => PROFILE_FIELDS[key as keyof ProfileUpdate] ?? key,
  );
}

const APPLICATION_STEPS: Record<
  Exclude<keyof ApplicationUpdate, "decision">,
  string
> = {
  submitted: "application submitted",
  invited: "invited to interview",
  interviewPrep: "interview prep done",
  mockInterview: "mock interview done",
  benchPrep: "bench test prep done",
  benchMock: "mock bench test done",
  interviewAttended: "interview attended",
  noBenchTest: "no bench test",
};

/** "application submitted; not: invited to interview; decision: accepted". */
export function applicationChanges(update: ApplicationUpdate): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(update)) {
    if (key === "decision") {
      parts.push(value ? `decision: ${String(value)}` : "decision cleared");
      continue;
    }
    const label = APPLICATION_STEPS[key as keyof typeof APPLICATION_STEPS];
    if (label) parts.push(value ? label : `unticked "${label}"`);
  }
  return parts.join("; ");
}

const PREP_ITEMS: Record<PrepItemId, string> = {
  personal: "Personal and motivation questions",
  behavioural: "Behavioural questions",
  situational: "Situational and ethical questions",
  clinical: "Clinical and case-based questions",
  policy: "US dental care and policy questions",
  "your-questions": "Your questions for them",
  "bench-class2-prep": "Bench test: Class II amalgam preparation",
  "bench-class3-prep": "Bench test: Class III composite preparation",
  "bench-crown-prep": "Bench test: posterior crown preparation",
  "bench-restorations": "Bench test: Class II restorations",
  "bench-rubber-dam": "Bench test: rubber dam isolation",
  "bench-timed-mock": "Bench test: full timed mock",
};

export function prepItemName(id: PrepItemId): string {
  return PREP_ITEMS[id];
}

/** A school's name from its slug (the slug itself if there is no such school). */
export async function schoolName(slug: string): Promise<string> {
  const school = await getPrisma().dentalSchool.findUnique({
    where: { slug },
    select: { name: true },
  });
  return school?.name ?? slug;
}
