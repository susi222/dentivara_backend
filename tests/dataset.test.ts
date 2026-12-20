import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DATASET_COLUMNS,
  IDP_COLUMNS,
  isDeadlineDate,
  parseSchoolsCsv,
  programPageUrls,
  slugify,
} from "../src/schools/dataset";
import { SCHOOL_ABBREVIATIONS } from "../src/schools/abbreviations";

const header = DATASET_COLUMNS.map((column) => `"${column}"`).join(",");
const validRow = [
  "Test School of Dentistry",
  "Test University",
  "Boston",
  "Massachusetts",
  "DMD",
  "4 years",
  "2026-27 | Per year | All students $1",
  "AADSAS: December 1",
  "DAT; 3 letters, incl. one dentist",
  "https://dental.example.edu",
  "Not found on official site",
]
  .map((value) => `"${value}"`)
  .join(",");

describe("slugify", () => {
  it("creates URL-safe slugs", () => {
    expect(slugify("UCLA School of Dentistry")).toBe(
      "ucla-school-of-dentistry",
    );
    expect(slugify("Arthur A. Dugoni School of Dentistry")).toBe(
      "arthur-a-dugoni-school-of-dentistry",
    );
    expect(slugify("Texas A&M College of Dentistry")).toBe(
      "texas-a-and-m-college-of-dentistry",
    );
  });
});

describe("parseSchoolsCsv", () => {
  it("maps a valid row to a school record, keeping quoted commas", () => {
    const [school] = parseSchoolsCsv(`${header}\n${validRow}\n`);
    expect(school).toMatchObject({
      slug: "test-school-of-dentistry",
      name: "Test School of Dentistry",
      state: "Massachusetts",
      programType: "DMD",
      admissionRequirements: "DAT; 3 letters, incl. one dentist",
    });
  });

  it("rejects a header that does not match the 11 dataset columns", () => {
    expect(() => parseSchoolsCsv(`"School Name","City"\n"A","B"\n`)).toThrow(
      /Unexpected CSV header/,
    );
  });

  it("rejects an invalid program type with the row number", () => {
    const badRow = validRow.replace('"DMD"', '"MD"');
    expect(() => parseSchoolsCsv(`${header}\n${badRow}\n`)).toThrow(
      /row 2.*Program Type/,
    );
  });

  it("rejects duplicate schools", () => {
    expect(() =>
      parseSchoolsCsv(`${header}\n${validRow}\n${validRow}\n`),
    ).toThrow(/Duplicate/);
  });

  describe("with the international dentist program columns", () => {
    const idpHeader = [...DATASET_COLUMNS, ...IDP_COLUMNS]
      .map((column) => `"${column}"`)
      .join(",");
    const idpValues = [
      "02115",
      "188 Longwood Avenue, Boston, Massachusetts",
      "Advanced Standing Program",
      "INBDE",
      "100 or 5.0",
      "3",
      "ECE",
      "International applicants accepted",
      "-",
      "Yes",
      "--07-31",
      "https://dental.example.edu/idp ; https://dental.example.edu/idp/faq",
      "Official program page read Nov 20, 2026",
      "2026-11-20",
      "the following January",
    ];
    const idpRow = (values: string[]) =>
      `${validRow},${values.map((v) => `"${v}"`).join(",")}`;

    it("maps the extra columns", () => {
      const [school] = parseSchoolsCsv(`${idpHeader}\n${idpRow(idpValues)}\n`);
      expect(school).toMatchObject({
        zipCode: "02115",
        programName: "Advanced Standing Program",
        credentialEvaluation: "ECE",
        acceptsInternational: "Yes",
        deadlineDate: "--07-31",
        lastChecked: "2026-11-20",
        classStart: "the following January",
      });
      expect(programPageUrls(school.officialProgramPage)).toEqual([
        "https://dental.example.edu/idp",
        "https://dental.example.edu/idp/faq",
      ]);
    });

    it("rejects a bad ZIP code or a program page without a URL", () => {
      const badZip = [...idpValues];
      badZip[0] = "2115";
      expect(() =>
        parseSchoolsCsv(`${idpHeader}\n${idpRow(badZip)}\n`),
      ).toThrow(/ZIP Code/);
      const noUrl = [...idpValues];
      noUrl[11] = "the school website";
      expect(() => parseSchoolsCsv(`${idpHeader}\n${idpRow(noUrl)}\n`)).toThrow(
        /Official Program Page/,
      );
    });

    it("rejects an unknown international value or an invalid deadline date", () => {
      const badVisa = [...idpValues];
      badVisa[9] = "Maybe";
      expect(() =>
        parseSchoolsCsv(`${idpHeader}
${idpRow(badVisa)}
`),
      ).toThrow(/International Applicants/);
      const badDate = [...idpValues];
      badDate[10] = "July 31";
      expect(() =>
        parseSchoolsCsv(`${idpHeader}
${idpRow(badDate)}
`),
      ).toThrow(/Deadline Date/);
    });

    it("leaves the extra fields empty for an 11-column file", () => {
      const [school] = parseSchoolsCsv(`${header}\n${validRow}\n`);
      expect(school.zipCode).toBe("");
      expect(school.officialProgramPage).toBe("");
    });
  });
});

describe("isDeadlineDate", () => {
  it.each(["", "2027-01-29", "--07-31", "--02-29"])("accepts %j", (value) => {
    expect(isDeadlineDate(value)).toBe(true);
  });

  it.each(["July 31", "2027-02-30", "--13-01", "2027-1-29", "--07-31 "])(
    "rejects %j",
    (value) => {
      expect(isDeadlineDate(value)).toBe(false);
    },
  );
});

describe("committed dataset (prisma/data/dental_schools.csv)", () => {
  const csv = readFileSync(
    path.join(process.cwd(), "prisma/data/dental_schools.csv"),
    "utf8",
  );
  const schools = parseSchoolsCsv(csv);

  it("holds the international dentist program schools with every IDP column filled", () => {
    expect(schools.length).toBeGreaterThanOrEqual(45);
    for (const school of schools) {
      expect(school.internationalDentistProgram).toMatch(/^Yes - /);
      expect(school.zipCode).toMatch(/^\d{5}(-\d{4})?$/);
      expect(
        programPageUrls(school.officialProgramPage).length,
      ).toBeGreaterThan(0);
    }
  });

  it("states for every school whether it accepts international applicants", () => {
    for (const school of schools) {
      expect(["Yes", "No", "Not published"]).toContain(
        school.acceptsInternational,
      );
      expect(isDeadlineDate(school.deadlineDate)).toBe(true);
    }
  });

  it("has a unique slug for every school", () => {
    expect(new Set(schools.map((school) => school.slug)).size).toBe(
      schools.length,
    );
  });

  it("uses full state names and only DDS/DMD program types", () => {
    for (const school of schools) {
      expect(school.state.length).toBeGreaterThan(2);
      expect(["DDS", "DMD"]).toContain(school.programType);
    }
  });

  it("gives every school abbreviations, with a short badge first", () => {
    for (const school of schools) {
      const [badge, ...rest] = school.abbreviations.split("; ");
      expect(badge, school.slug).toMatch(/^[A-Za-z]{2,5}$/);
      for (const alias of rest) expect(alias, school.slug).not.toBe("");
    }
  });

  it("has no abbreviations for schools that are not in the CSV", () => {
    const slugs = new Set(schools.map((school) => school.slug));
    for (const slug of Object.keys(SCHOOL_ABBREVIATIONS)) {
      expect(slugs.has(slug), slug).toBe(true);
    }
  });

  it("labels every International Dentist Program value consistently", () => {
    for (const school of schools) {
      expect(school.internationalDentistProgram).toMatch(
        /^(Yes - |No - |Unclear - |Not found on official site)/,
      );
    }
  });
});
