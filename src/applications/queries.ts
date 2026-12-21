import { z } from "zod";
import { getPrisma } from "../db.js";
import {
  schoolReadiness,
  type ApplicationInput,
  type ProfileInput,
} from "../readiness/calculate.js";
import { summarySelect } from "../schools/queries.js";

/** Profile fields the readiness calculation reads. */
const readinessProfileSelect = {
  inbdeStatus: true,
  nbdePassed: true,
  datPassed: true,
  toeflStatus: true,
  toeflIbtScore: true,
  toeflBandScore: true,
  eceStatus: true,
  eceGpa: true,
  wesStatus: true,
  wesGpa: true,
  resumeStatus: true,
  sopStatus: true,
  lettersCount: true,
  dentpinObtained: true,
  caapidAccountCreated: true,
  caapidBoard: true,
  caapidToefl: true,
  caapidCredential: true,
  caapidDocuments: true,
} as const;

/** School fields the readiness calculation reads (its published requirements). */
const requirementSelect = {
  boardExam: true,
  toeflMinimum: true,
  credentialEvaluation: true,
  lettersOfRecommendation: true,
} as const;

const applicationSelect = {
  submitted: true,
  invited: true,
  interviewPrep: true,
  mockInterview: true,
  benchPrep: true,
  benchMock: true,
  interviewAttended: true,
  noBenchTest: true,
  decision: true,
} as const;

/** Application steps and decision the applicant can change; send only what changed. */
export const applicationUpdateSchema = z
  .object({
    submitted: z.boolean(),
    invited: z.boolean(),
    interviewPrep: z.boolean(),
    mockInterview: z.boolean(),
    benchPrep: z.boolean(),
    benchMock: z.boolean(),
    interviewAttended: z.boolean(),
    noBenchTest: z.boolean(),
    decision: z.enum(["accepted", "rejected", "waitlisted"]).nullable(),
  })
  .partial()
  .strict();

export type ApplicationUpdate = z.infer<typeof applicationUpdateSchema>;

async function readinessProfile(userId: string): Promise<ProfileInput | null> {
  return getPrisma().user.findUnique({
    where: { id: userId },
    select: readinessProfileSelect,
  });
}

/** The user's applications, most recently added first, each with its readiness. */
export async function listApplications(userId: string) {
  const prisma = getPrisma();
  const [profile, rows] = await Promise.all([
    readinessProfile(userId),
    prisma.appliedSchool.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      select: {
        ...applicationSelect,
        school: { select: { ...summarySelect, ...requirementSelect } },
      },
    }),
  ]);
  if (!profile) return [];
  return rows.map(({ school, ...application }) => {
    const {
      boardExam,
      toeflMinimum,
      credentialEvaluation,
      lettersOfRecommendation,
      ...summary
    } = school;
    return {
      school: summary,
      application,
      readiness: schoolReadiness(
        profile,
        {
          boardExam,
          toeflMinimum,
          credentialEvaluation,
          lettersOfRecommendation,
        },
        application,
      ),
    };
  });
}

async function schoolId(slug: string): Promise<string | null> {
  const school = await getPrisma().dentalSchool.findUnique({
    where: { slug },
    select: { id: true },
  });
  return school?.id ?? null;
}

/** Adds a school to the user's applications. Adding it again changes nothing. False if no such school. */
export async function addApplication(
  userId: string,
  slug: string,
): Promise<boolean> {
  const id = await schoolId(slug);
  if (!id) return false;
  // Not an upsert: two requests at the same instant must both succeed (see saveSchool).
  await getPrisma().appliedSchool.createMany({
    data: [{ userId, schoolId: id }],
    skipDuplicates: true,
  });
  return true;
}

/** Updates an application's steps; false when the user has not added that school. */
export async function updateApplication(
  userId: string,
  slug: string,
  changes: ApplicationUpdate,
): Promise<boolean> {
  const { count } = await getPrisma().appliedSchool.updateMany({
    where: { userId, school: { slug } },
    data: changes,
  });
  return count > 0;
}

/** Removes a school from the user's applications (no error if it was not there). */
export async function removeApplication(userId: string, slug: string) {
  await getPrisma().appliedSchool.deleteMany({
    where: { userId, school: { slug } },
  });
}

/**
 * Readiness for one school (school details page), and the application if the user added the
 * school. Null when there is no such school.
 */
export async function readinessForSchool(userId: string, slug: string) {
  const prisma = getPrisma();
  const [profile, school] = await Promise.all([
    readinessProfile(userId),
    prisma.dentalSchool.findUnique({
      where: { slug },
      select: {
        ...requirementSelect,
        appliedBy: { where: { userId }, select: applicationSelect },
      },
    }),
  ]);
  if (!profile || !school) return null;
  const { appliedBy, ...requirements } = school;
  const application: ApplicationInput | null = appliedBy[0] ?? null;
  return {
    application,
    readiness: schoolReadiness(profile, requirements, application),
  };
}

/** How many schools the user tracks in Apply & Track, and whether one of them is `slug`. */
export async function trackedCount(userId: string, slug: string) {
  const prisma = getPrisma();
  const [count, mine] = await Promise.all([
    prisma.appliedSchool.count({ where: { userId } }),
    prisma.appliedSchool.count({ where: { userId, school: { slug } } }),
  ]);
  return { count, tracked: mine > 0 };
}
