import { parse } from "csv-parse/sync";
import { z } from "zod";
import { abbreviationsFor } from "./abbreviations.js";

/** The 11 required column headers of prisma/data/dental_schools.csv, in order. */
export const DATASET_COLUMNS = [
  "School Name",
  "University",
  "City",
  "State",
  "Program Type",
  "Program Duration",
  "Tuition Fees",
  "Application Deadline",
  "Admission Requirements",
  "Official Website",
  "International Dentist Program",
] as const;

/**
 * Optional international dentist (IDP) program columns. When present they follow the required
 * columns, in this order, and every row must fill them.
 */
export const IDP_COLUMNS = [
  "ZIP Code",
  "Address",
  "Program Name",
  "Board Exam",
  "TOEFL Minimum",
  "Letters of Recommendation",
  "Credential Evaluation",
  "Who Can Apply",
  "Other Requirements",
  "International Applicants",
  "Deadline Date",
  "Official Program Page",
  "How Checked",
  "Last Checked",
  "Class Starts",
] as const;

const text = z.string().trim().min(1);

/** Whether the school accepts international applicants (visa holders), per its official site. */
export const INTERNATIONAL_VALUES = ["Yes", "No", "Not published"] as const;

/**
 * A sortable application deadline: "2027-01-29" when the school states the year, "--07-31" for
 * a yearly date it states without one, or "" when it publishes no single date.
 */
export function isDeadlineDate(value: string): boolean {
  if (value === "") return true;
  const match = /^(\d{4}|-)-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = match[1] === "-" ? 2024 : Number(match[1]); // 2024: a leap year allows Feb 29
  const date = new Date(Date.UTC(year, Number(match[2]) - 1, Number(match[3])));
  return (
    date.getUTCMonth() === Number(match[2]) - 1 &&
    date.getUTCDate() === Number(match[3])
  );
}

const requiredSchema = z.object({
  "School Name": text,
  University: text,
  City: text,
  State: text,
  "Program Type": z.enum(["DDS", "DMD"]),
  "Program Duration": text,
  "Tuition Fees": text,
  "Application Deadline": text,
  "Admission Requirements": text,
  "Official Website": z.url({ protocol: /^https$/ }),
  "International Dentist Program": text,
});

const idpSchema = z.object({
  "ZIP Code": z
    .string()
    .trim()
    .regex(/^\d{5}(-\d{4})?$/, "expected a US ZIP code"),
  Address: text,
  "Program Name": text,
  "Board Exam": text,
  "TOEFL Minimum": text,
  "Letters of Recommendation": text,
  "Credential Evaluation": text,
  "Who Can Apply": text,
  "Other Requirements": text,
  "International Applicants": z.enum(INTERNATIONAL_VALUES),
  "Deadline Date": z
    .string()
    .trim()
    .refine(isDeadlineDate, "expected YYYY-MM-DD, --MM-DD (yearly) or empty"),
  "Official Program Page": text,
  "How Checked": text,
  "Last Checked": z.iso.date(),
  // Which class the Deadline Date is for, as the school states it: "July 2027", "spring 2028";
  // for a yearly date, relative to it: "the following May". Empty when the school doesn't say.
  "Class Starts": z.string().trim().max(60),
});

export type SchoolRecord = {
  slug: string;
  name: string;
  university: string;
  city: string;
  state: string;
  programType: "DDS" | "DMD";
  programDuration: string;
  tuitionFees: string;
  applicationDeadline: string;
  admissionRequirements: string;
  officialWebsite: string;
  internationalDentistProgram: string;
  zipCode: string;
  address: string;
  programName: string;
  boardExam: string;
  toeflMinimum: string;
  lettersOfRecommendation: string;
  credentialEvaluation: string;
  whoCanApply: string;
  otherRequirements: string;
  acceptsInternational: string;
  deadlineDate: string;
  officialProgramPage: string;
  howChecked: string;
  lastChecked: string;
  /** Which class the deadline is for: "July 2027", "the following May" or "". */
  classStart: string;
  /** From SCHOOL_ABBREVIATIONS, not the CSV: "; "-separated, the first is the badge. */
  abbreviations: string;
};

/** URL-safe identifier from a school name, e.g. "UCLA School of Dentistry" -> "ucla-school-of-dentistry". */
export function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The https URLs listed in an "Official Program Page" cell (" ; "-separated). */
export function programPageUrls(value: string): string[] {
  return value.match(/https:\/\/[^\s;]+/g) ?? [];
}

/**
 * Parses and validates the school dataset CSV. The header must be the 11 required columns,
 * optionally followed by all IDP columns. Throws with the offending row number if a value is
 * missing or invalid, or two schools share a slug.
 */
export function parseSchoolsCsv(csv: string): SchoolRecord[] {
  let hasIdp = false;
  const rows: Record<string, string>[] = parse(csv, {
    bom: true,
    skip_empty_lines: true,
    columns: (header: string[]) => {
      const required = DATASET_COLUMNS.join("|");
      const full = [...DATASET_COLUMNS, ...IDP_COLUMNS].join("|");
      const got = header.map((h) => h.trim()).join("|");
      if (got !== required && got !== full) {
        throw new Error(
          `Unexpected CSV header. Expected: ${DATASET_COLUMNS.join(", ")}, optionally followed by: ${IDP_COLUMNS.join(", ")}`,
        );
      }
      hasIdp = got === full;
      return header.map((h) => h.trim());
    },
  });

  const seen = new Set<string>();
  return rows.map((raw, index) => {
    const schema = hasIdp ? requiredSchema.merge(idpSchema) : requiredSchema;
    const result = schema.safeParse(raw);
    if (!result.success) {
      const problems = result.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ");
      throw new Error(`Invalid CSV row ${index + 2}: ${problems}`);
    }
    const row = result.data as Record<string, string>;
    const slug = slugify(row["School Name"]);
    if (seen.has(slug))
      throw new Error(`Duplicate school on CSV row ${index + 2}: ${slug}`);
    seen.add(slug);
    if (hasIdp && programPageUrls(row["Official Program Page"]).length === 0)
      throw new Error(
        `Invalid CSV row ${index + 2}: Official Program Page has no https URL`,
      );

    const idp = (column: (typeof IDP_COLUMNS)[number]) =>
      hasIdp ? row[column] : "";
    return {
      slug,
      name: row["School Name"],
      university: row.University,
      city: row.City,
      state: row.State,
      programType: row["Program Type"] as "DDS" | "DMD",
      programDuration: row["Program Duration"],
      tuitionFees: row["Tuition Fees"],
      applicationDeadline: row["Application Deadline"],
      admissionRequirements: row["Admission Requirements"],
      officialWebsite: row["Official Website"],
      internationalDentistProgram: row["International Dentist Program"],
      zipCode: idp("ZIP Code"),
      address: idp("Address"),
      programName: idp("Program Name"),
      boardExam: idp("Board Exam"),
      toeflMinimum: idp("TOEFL Minimum"),
      lettersOfRecommendation: idp("Letters of Recommendation"),
      credentialEvaluation: idp("Credential Evaluation"),
      whoCanApply: idp("Who Can Apply"),
      otherRequirements: idp("Other Requirements"),
      acceptsInternational: idp("International Applicants"),
      deadlineDate: idp("Deadline Date"),
      officialProgramPage: idp("Official Program Page"),
      howChecked: idp("How Checked"),
      lastChecked: idp("Last Checked"),
      classStart: idp("Class Starts"),
      abbreviations: abbreviationsFor(slug),
    };
  });
}
