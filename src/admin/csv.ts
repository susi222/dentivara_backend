import { ROLE_NAMES } from "../auth/roles.js";
import type { Plan, Role } from "../generated/prisma/client.js";
import { planName } from "../plans/catalog.js";

/**
 * CSV for the admin downloads (users, activity). Values are quoted when needed, and cells that
 * start like a formula (=, +, -, @) get a leading apostrophe so a spreadsheet shows them as text
 * instead of running them.
 */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return (
    rows
      .map((row) =>
        row
          .map((value) => {
            let text =
              value === null || value === undefined ? "" : String(value);
            if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
            return /[",\r\n]/.test(text)
              ? `"${text.replace(/"/g, '""')}"`
              : text;
          })
          .join(","),
      )
      .join("\r\n") + "\r\n"
  );
}

/** "users-2026-11-30.csv" */
export function csvFilename(name: string, now = new Date()) {
  return `${name}-${now.toISOString().slice(0, 10)}.csv`;
}

const EXAM: Record<string, string> = {
  not_started: "Not started",
  preparing: "Preparing",
  scheduled: "Exam scheduled",
  done: "Passed / taken",
};
const EVALUATION: Record<string, string> = {
  not_started: "Not started",
  in_progress: "In progress",
  completed: "Completed",
};
const DOCUMENT: Record<string, string> = {
  not_started: "Not started",
  drafting: "Drafting",
  reviewed: "Reviewed and final",
};
const GENDER: Record<string, string> = {
  female: "Female",
  male: "Male",
  non_binary: "Non-binary",
  prefer_not_to_say: "Prefer not to say",
};
const TIME_ZONE: Record<string, string> = {
  ET: "Eastern Time (ET)",
  CT: "Central Time (CT)",
  MT: "Mountain Time (MT)",
  PT: "Pacific Time (PT)",
  AKT: "Alaska Time (AKT)",
  HT: "Hawaii Time (HT)",
  AT: "Atlantic Time (AT)",
  outside: "Outside the U.S.",
};

const yesNo = (value: boolean) => (value ? "Yes" : "No");
const date = (value: Date | null) => (value ? value.toISOString() : "");

type ExportUser = {
  role: Role;
  createdAt: Date;
  lastLoginAt: Date | null;
  suspendedAt: Date | null;
  deleteOn: Date | null;
  profile: {
    firstName: string;
    lastName: string;
    email: string;
    phone: string | null;
    state: string | null;
    timeZone: string | null;
    gender: string | null;
    inbdeStatus: string;
    nbdePassed: boolean;
    datPassed: boolean;
    toeflStatus: string;
    toeflIbtScore: number | null;
    toeflBandScore: number | null;
    eceStatus: string;
    eceGpa: number | null;
    wesStatus: string;
    wesGpa: number | null;
    resumeStatus: string;
    sopStatus: string;
    lettersCount: number;
    dentpinObtained: boolean;
    caapidAccountCreated: boolean;
    caapidBoard: boolean;
    caapidToefl: boolean;
    caapidCredential: boolean;
    caapidDocuments: boolean;
  };
  readiness: { percent: number };
  applicationCount: number;
  savedCount: number;
  plan: Plan;
  planExpiresAt: Date | null;
};

/** The users download: everything on their Profile page, with the same wording. */
export function usersCsv(users: ExportUser[]): string {
  return toCsv([
    [
      "First name",
      "Last name",
      "Email",
      "Role",
      "Plan",
      "Plan ends",
      "Phone",
      "State of residence",
      "Time zone",
      "Gender",
      "iNBDE",
      "Passed NBDE Part I and II",
      "Passed DAT",
      "TOEFL status",
      "TOEFL iBT total",
      "TOEFL band score",
      "ECE status",
      "ECE U.S. GPA",
      "WES status",
      "WES U.S. GPA",
      "Resume / CV",
      "Statement of purpose",
      "Letters received",
      "DENTPIN obtained",
      "CAAPID account created",
      "CAAPID: board exams checked",
      "CAAPID: TOEFL checked",
      "CAAPID: credential evaluation checked",
      "CAAPID: documents checked",
      "Readiness %",
      "Schools applying to",
      "Schools saved",
      "Joined",
      "Last active",
      "Status",
    ],
    ...users.map(({ profile: p, ...u }) => [
      p.firstName,
      p.lastName,
      p.email,
      ROLE_NAMES[u.role],
      u.role === "user" ? planName(u.plan) : "",
      u.role === "user" ? date(u.planExpiresAt) : "",
      p.phone,
      p.state,
      p.timeZone ? TIME_ZONE[p.timeZone] : "",
      p.gender ? GENDER[p.gender] : "",
      EXAM[p.inbdeStatus],
      yesNo(p.nbdePassed),
      yesNo(p.datPassed),
      EXAM[p.toeflStatus],
      p.toeflIbtScore,
      p.toeflBandScore,
      EVALUATION[p.eceStatus],
      p.eceGpa,
      EVALUATION[p.wesStatus],
      p.wesGpa,
      DOCUMENT[p.resumeStatus],
      DOCUMENT[p.sopStatus],
      p.lettersCount,
      yesNo(p.dentpinObtained),
      yesNo(p.caapidAccountCreated),
      yesNo(p.caapidBoard),
      yesNo(p.caapidToefl),
      yesNo(p.caapidCredential),
      yesNo(p.caapidDocuments),
      u.readiness.percent,
      u.applicationCount,
      u.savedCount,
      date(u.createdAt),
      date(u.lastLoginAt),
      u.deleteOn
        ? `Deleting on ${u.deleteOn.toISOString().slice(0, 10)}`
        : u.suspendedAt
          ? "Suspended"
          : "Active",
    ]),
  ]);
}
