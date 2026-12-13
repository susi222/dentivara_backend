import { z } from "zod";
import { personName } from "../auth/validation.js";

/** U.S. states (and DC / Puerto Rico) for "State of residence", plus an option for abroad. */
export const STATE_OPTIONS = [
  "Alabama",
  "Alaska",
  "Arizona",
  "Arkansas",
  "California",
  "Colorado",
  "Connecticut",
  "Delaware",
  "District of Columbia",
  "Florida",
  "Georgia",
  "Hawaii",
  "Idaho",
  "Illinois",
  "Indiana",
  "Iowa",
  "Kansas",
  "Kentucky",
  "Louisiana",
  "Maine",
  "Maryland",
  "Massachusetts",
  "Michigan",
  "Minnesota",
  "Mississippi",
  "Missouri",
  "Montana",
  "Nebraska",
  "Nevada",
  "New Hampshire",
  "New Jersey",
  "New Mexico",
  "New York",
  "North Carolina",
  "North Dakota",
  "Ohio",
  "Oklahoma",
  "Oregon",
  "Pennsylvania",
  "Puerto Rico",
  "Rhode Island",
  "South Carolina",
  "South Dakota",
  "Tennessee",
  "Texas",
  "Utah",
  "Vermont",
  "Virginia",
  "Washington",
  "West Virginia",
  "Wisconsin",
  "Wyoming",
  "Outside the U.S.",
] as const;

/** U.S. time zones (plus Atlantic for Puerto Rico), or outside the U.S. */
export const TIME_ZONES = [
  "ET",
  "CT",
  "MT",
  "PT",
  "AKT",
  "HT",
  "AT",
  "outside",
] as const;

const examStatus = z.enum(["not_started", "preparing", "scheduled", "done"]);
const evaluationStatus = z.enum(["not_started", "in_progress", "completed"]);
const gpa = z
  .number()
  .min(0, { error: "GPA ranges from 0 to 4." })
  .max(4, { error: "GPA ranges from 0 to 4." });
const documentStatus = z.enum(["not_started", "drafting", "reviewed"]);

/** Empty strings from cleared form fields become null. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? null : value), schema.nullable());

/**
 * Fields the applicant can change on the Profile page. Every field is optional (send only what
 * changed); unknown fields, including email and password, are rejected.
 */
export const profileUpdateSchema = z
  .object({
    firstName: personName("First name"),
    lastName: personName("Last name"),
    // Required: it can be changed but not cleared. (Stored as optional in the database, so
    // accounts from before this rule still load; the Profile page asks them to add one.)
    phone: z.preprocess(
      (value) => (value === null ? "" : value),
      z
        .string({ error: "Enter your phone number." })
        .trim()
        .min(1, { error: "Enter your phone number.", abort: true })
        .max(30, { error: "Phone number is too long." })
        .regex(/^\+?[\d\s().-]{7,30}$/, {
          error: "Enter a valid phone number (digits, spaces, + - ( ) only).",
        }),
    ),
    state: optional(
      z.enum(STATE_OPTIONS, { error: "Choose a state from the list." }),
    ),
    timeZone: optional(
      z.enum(TIME_ZONES, { error: "Choose a time zone from the list." }),
    ),
    gender: optional(
      z.enum(["female", "male", "non_binary", "prefer_not_to_say"]),
    ),
    inbdeStatus: examStatus,
    nbdePassed: z.boolean(),
    datPassed: z.boolean(),
    toeflStatus: examStatus,
    toeflIbtScore: optional(
      z
        .number()
        .int({ error: "Enter a whole number." })
        .min(0)
        .max(120, { error: "TOEFL iBT scores go up to 120." }),
    ),
    toeflBandScore: optional(
      z
        .number()
        .min(1, { error: "Band scores range from 1 to 6." })
        .max(6, { error: "Band scores range from 1 to 6." })
        .refine((n) => Number.isInteger(n * 2), {
          error: "Band scores go in steps of 0.5.",
        }),
    ),
    eceStatus: evaluationStatus,
    eceGpa: optional(gpa),
    wesStatus: evaluationStatus,
    wesGpa: optional(gpa),
    resumeStatus: documentStatus,
    sopStatus: documentStatus,
    lettersCount: z
      .number()
      .int()
      .min(0)
      .max(10, { error: "Up to 10 letters." }),
    dentpinObtained: z.boolean(),
    caapidAccountCreated: z.boolean(),
    caapidBoard: z.boolean(),
    caapidToefl: z.boolean(),
    caapidCredential: z.boolean(),
    caapidDocuments: z.boolean(),
  })
  .partial()
  .strict();

export type ProfileUpdate = z.infer<typeof profileUpdateSchema>;
