import { z } from "zod";
import { getPrisma } from "../db.js";

/** Fields shown on school cards in the list (Task 2: "basic information"), plus tuition. */
export const summarySelect = {
  slug: true,
  name: true,
  university: true,
  city: true,
  state: true,
  programType: true,
  programDuration: true,
  tuitionFees: true,
  internationalDentistProgram: true,
  programName: true,
  acceptsInternational: true,
  deadlineDate: true,
  classStart: true,
  abbreviations: true,
} as const;

/** Every dataset field, used for the detail and comparison views. */
const detailSelect = {
  ...summarySelect,
  applicationDeadline: true,
  admissionRequirements: true,
  officialWebsite: true,
  zipCode: true,
  address: true,
  programName: true,
  boardExam: true,
  toeflMinimum: true,
  lettersOfRecommendation: true,
  credentialEvaluation: true,
  whoCanApply: true,
  otherRequirements: true,
  officialProgramPage: true,
  howChecked: true,
  lastChecked: true,
} as const;

export const schoolFiltersSchema = z.object({
  q: z.string().trim().max(100).optional(),
  state: z.string().trim().max(50).optional(),
  /** "yes": only schools that publish an International Dentist / advanced standing program. */
  intl: z.literal("yes").optional(),
  /** "yes": accepts international applicants; "no": US citizens and permanent residents only. */
  visa: z.enum(["yes", "no"]).optional(),
});

export type SchoolFilters = z.infer<typeof schoolFiltersSchema>;

/**
 * Schools ordered by name. `q` matches name, university, city or abbreviation ("UCSF",
 * "NYU"); `state` matches exactly;
 * `intl` keeps schools whose International Dentist Program value starts with "Yes"; `visa`
 * keeps schools that do ("yes") or do not ("no") accept international applicants.
 */
export async function listSchools({
  q,
  state,
  intl,
  visa,
}: SchoolFilters = {}) {
  return getPrisma().dentalSchool.findMany({
    where: {
      ...(q && {
        OR: [
          { name: { contains: q, mode: "insensitive" } },
          { university: { contains: q, mode: "insensitive" } },
          { city: { contains: q, mode: "insensitive" } },
          { abbreviations: { contains: q, mode: "insensitive" } },
        ],
      }),
      ...(state && { state: { equals: state, mode: "insensitive" } }),
      ...(intl && { internationalDentistProgram: { startsWith: "Yes" } }),
      ...(visa && { acceptsInternational: visa === "yes" ? "Yes" : "No" }),
    },
    select: summarySelect,
    orderBy: { name: "asc" },
  });
}

/** Distinct states that have at least one school, for the state filter. */
export async function listStates(): Promise<string[]> {
  const rows = await getPrisma().dentalSchool.findMany({
    distinct: ["state"],
    select: { state: true },
    orderBy: { state: "asc" },
  });
  return rows.map((row) => row.state);
}

export async function getSchoolBySlug(slug: string) {
  return getPrisma().dentalSchool.findUnique({
    where: { slug },
    select: detailSelect,
  });
}

export type SchoolSummary = Awaited<ReturnType<typeof listSchools>>[number];
export type SchoolDetail = NonNullable<
  Awaited<ReturnType<typeof getSchoolBySlug>>
>;
