import { readFileSync } from "node:fs";
import { parse } from "csv-parse/sync";
import { describe, expect, it } from "vitest";
import {
  preparationReadiness,
  schoolReadiness,
  type ApplicationInput,
  type ProfileInput,
  type SchoolInput,
} from "../src/readiness/calculate";
import {
  boardRequirement,
  credentialRequirement,
  lettersRequired,
  toeflRequirement,
} from "../src/readiness/requirements";

const blank: ProfileInput = {
  inbdeStatus: "not_started",
  nbdePassed: false,
  datPassed: false,
  toeflStatus: "not_started",
  toeflIbtScore: null,
  toeflBandScore: null,
  eceStatus: "not_started",
  eceGpa: null,
  wesStatus: "not_started",
  wesGpa: null,
  resumeStatus: "not_started",
  sopStatus: "not_started",
  lettersCount: 0,
  dentpinObtained: false,
  caapidAccountCreated: false,
  caapidBoard: false,
  caapidToefl: false,
  caapidCredential: false,
  caapidDocuments: false,
};

const allCaapid = {
  caapidBoard: true,
  caapidToefl: true,
  caapidCredential: true,
  caapidDocuments: true,
};

/** Everything in preparation done, with an ECE evaluation, GPA 3.2 and TOEFL iBT 95. */
const prepared: ProfileInput = {
  ...blank,
  inbdeStatus: "done",
  toeflStatus: "done",
  toeflIbtScore: 95,
  eceStatus: "completed",
  eceGpa: 3.2,
  resumeStatus: "reviewed",
  sopStatus: "reviewed",
  lettersCount: 3,
  dentpinObtained: true,
  caapidAccountCreated: true,
  ...allCaapid,
};

const school: SchoolInput = {
  boardExam: "NBDE Part I and II, or INBDE",
  toeflMinimum: "90 iBT minimum",
  credentialEvaluation: "ECE or WES course-by-course",
  lettersOfRecommendation: "3: two dental faculty and one of your choice",
};

const noApplication = null;
const allSteps: ApplicationInput = {
  submitted: true,
  invited: true,
  interviewPrep: true,
  mockInterview: true,
  benchPrep: true,
  benchMock: true,
  interviewAttended: true,
  noBenchTest: false,
  decision: null,
};

const stepOf = (r: ReturnType<typeof schoolReadiness>, key: string) =>
  r.steps.find((s) => s.key === key)!;

describe("reading school requirements", () => {
  it("reads TOEFL minimums on both scales", () => {
    expect(toeflRequirement("90 iBT minimum")).toMatchObject({
      minIbt: 90,
      minBand: null,
    });
    expect(
      toeflRequirement("4.5 overall minimum, new format only"),
    ).toMatchObject({ minIbt: null, minBand: 4.5 });
    expect(
      toeflRequirement("iBT: 5 (new scale) or 100 (previous scale)"),
    ).toMatchObject({ minIbt: 100, minBand: 5 });
    expect(
      toeflRequirement(
        "5 overall and 4.5 per section; Legacy scores: 94 overall",
      ),
    ).toMatchObject({ minIbt: 94, minBand: 5 });
    expect(
      toeflRequirement("80 (before January 2026) or 4.0 (new scale) iBT"),
    ).toMatchObject({ minIbt: 80, minBand: 4 });
  });

  it("treats 'no fixed minimum' and unpublished values as no minimum", () => {
    expect(
      toeflRequirement(
        "TOEFL iBT taken within 2 years; No fixed minimum, judged competitively; Accepted applicants average 100",
      ),
    ).toEqual({
      published: true,
      minIbt: null,
      minBand: null,
      preferred: false,
    });
    expect(toeflRequirement("Not published").published).toBe(false);
  });

  it("reads accepted evaluators and minimum GPA", () => {
    expect(
      credentialRequirement("ECE course-by-course only (WES not accepted)")
        .accepts,
    ).toEqual(["ECE"]);
    expect(credentialRequirement("ECE or WES").accepts).toEqual(["ECE", "WES"]);
    expect(credentialRequirement("NACES-approved evaluation").accepts).toBe(
      "any",
    );
    expect(credentialRequirement("ECE only; Minimum GPA of 2.50").minGpa).toBe(
      2.5,
    );
    expect(credentialRequirement("Not published")).toEqual({
      published: false,
      accepts: "any",
      minGpa: null,
    });
  });

  it("reads the number of letters and the board exam", () => {
    expect(lettersRequired("2: dean and one faculty member")).toBe(2);
    expect(lettersRequired("Not published")).toBe(3);
    expect(
      boardRequirement(
        "DAT required (not waived); NBDE or INBDE report accepted but not required",
      ).requiresDat,
    ).toBe(true);
    expect(boardRequirement("INBDE required").acceptsNbde).toBe(false);
    expect(boardRequirement("NBDE Part I and II, or INBDE").acceptsNbde).toBe(
      true,
    );
  });

  it("understands every school in the dataset without errors", () => {
    const rows: Record<string, string>[] = parse(
      readFileSync(
        new URL("../prisma/data/dental_schools.csv", import.meta.url),
      ),
      { columns: true },
    );
    for (const row of rows) {
      const toefl = toeflRequirement(row["TOEFL Minimum"]);
      if (toefl.minIbt != null) expect(toefl.minIbt).toBeGreaterThanOrEqual(60);
      if (toefl.minBand != null) expect(toefl.minBand).toBeLessThanOrEqual(6);
      const gpa = credentialRequirement(row["Credential Evaluation"]).minGpa;
      if (gpa != null) expect(gpa).toBeLessThanOrEqual(4);
      expect(lettersRequired(row["Letters of Recommendation"])).toBeGreaterThan(
        0,
      );
    }
  });
});

describe("preparation readiness (profile)", () => {
  it("is 0% for a new profile and 100% when every preparation step is done", () => {
    expect(preparationReadiness(blank).percent).toBe(0);
    expect(preparationReadiness(blank).nextStep).toBe(
      "DENTPIN and CAAPID account",
    );
    const done = preparationReadiness(prepared);
    expect(done.percent).toBe(100);
    expect(done.nextStep).toBeNull();
  });

  it("weights steps by effort, out of 100: the board exam alone is 30", () => {
    expect(
      preparationReadiness({ ...blank, inbdeStatus: "done" }).percent,
    ).toBe(30);
    expect(preparationReadiness({ ...blank, ...allCaapid }).percent).toBe(10);
    // Every step's weight is its real share, so they add up to 100.
    expect(
      preparationReadiness(blank).steps.reduce((sum, s) => sum + s.weight, 0),
    ).toBe(100);
  });

  it("starts with getting a DENTPIN and a CAAPID account, half the step each", () => {
    const first = (p: ProfileInput) => preparationReadiness(p).steps[0];
    expect(first(blank)).toMatchObject({
      key: "accounts",
      state: "todo",
      earned: 0,
      note: "Get your DENTPIN from the ADA first, then create your CAAPID account.",
    });
    expect(first({ ...blank, dentpinObtained: true })).toMatchObject({
      state: "in_progress",
      earned: 5,
      note: "DENTPIN done · Still to do: create your CAAPID account.",
    });
    expect(
      first({ ...blank, dentpinObtained: true, caapidAccountCreated: true }),
    ).toMatchObject({ state: "done", earned: 10 });
    expect(
      preparationReadiness({
        ...blank,
        dentpinObtained: true,
        caapidAccountCreated: true,
      }).nextStep,
    ).toBe("Board exam (iNBDE)");
  });

  it("gives partial credit for documents and shows exams in progress", () => {
    const r = preparationReadiness({
      ...blank,
      resumeStatus: "reviewed",
      lettersCount: 1,
      inbdeStatus: "scheduled",
    });
    const docs = r.steps.find((s) => s.key === "documents")!;
    expect(docs.state).toBe("in_progress");
    expect(docs.earned).toBeCloseTo(20 / 3 + 20 / 9); // resume + 1 of 3 letters
    expect(docs.note).toBe(
      "Resume reviewed · Statement not started · Letters 1 of 3",
    );
    expect(stepOf(r, "board")).toMatchObject({
      state: "in_progress",
      note: "Exam scheduled",
      earned: 0,
    });
  });

  it("accepts the NBDE Part I and II in place of the iNBDE", () => {
    expect(
      stepOf(preparationReadiness({ ...blank, nbdePassed: true }), "board")
        .state,
    ).toBe("done");
  });
});

describe("readiness for one school", () => {
  it("counts the requirements as 60 and the application steps as 40 of 100", () => {
    expect(schoolReadiness(prepared, school, noApplication).percent).toBe(60);
    const weights = schoolReadiness(prepared, school, noApplication).steps.map(
      (s) => s.weight,
    );
    expect(weights).toEqual([6, 18, 9, 9, 12, 6, 10, 5, 4, 4, 4, 4, 9]);
    expect(schoolReadiness(prepared, school, noApplication).nextStep).toBe(
      "Applied in CAAPID + fees paid",
    );
    expect(schoolReadiness(prepared, school, allSteps).percent).toBe(100);
    expect(
      schoolReadiness(prepared, school, { ...allSteps, decision: "accepted" })
        .decision,
    ).toBe("accepted");
  });

  it("tells preferred scores apart from hard minimums", () => {
    expect(
      toeflRequirement("5 or higher preferred (lower scores considered)"),
    ).toMatchObject({ minBand: 5, preferred: true });
    expect(
      toeflRequirement("Required; 95+ seriously considered"),
    ).toMatchObject({ minIbt: 95, preferred: true });
    expect(
      toeflRequirement(
        "Tests before January 21, 2026: minimum 94 (100+ competitive)",
      ),
    ).toMatchObject({ minIbt: 94, preferred: false });
    expect(toeflRequirement("95 iBT minimum").preferred).toBe(false);
  });

  it("counts the TOEFL step below a preferred score, with a note", () => {
    const preferred = {
      ...school,
      toeflMinimum: "5 or higher preferred (lower scores considered)",
    };
    const step = stepOf(
      schoolReadiness(
        { ...prepared, toeflIbtScore: null, toeflBandScore: 4.5 },
        preferred,
        null,
      ),
      "toefl",
    );
    expect(step).toMatchObject({
      state: "done",
      earned: 9,
      note: "Your band 4.5 is below this school's preferred 5; lower scores are considered.",
    });
  });

  it("leaves out the bench steps for a school without a bench test", () => {
    const noBench = {
      ...allSteps,
      benchPrep: false,
      benchMock: false,
      noBenchTest: true,
    };
    const r = schoolReadiness(prepared, school, noBench);
    expect(r.steps.map((s) => s.key)).not.toContain("benchPrep");
    expect(r.steps.map((s) => s.key)).not.toContain("benchMock");
    expect(stepOf(r, "interviewAttended").label).toBe("Interview attended");
    // Everything else is done, so the school is complete without a bench test.
    expect(r.percent).toBe(100);
    expect(r.nextStep).toBeNull();
    // With the bench test, the same application still has two steps to do.
    expect(
      schoolReadiness(prepared, school, { ...noBench, noBenchTest: false })
        .percent,
    ).toBe(92);
  });

  it("checks the TOEFL score against this school's minimum", () => {
    expect(
      stepOf(schoolReadiness(prepared, school, null), "toefl"),
    ).toMatchObject({
      state: "done",
      note: "Your iBT 95 meets this school's 90 minimum.",
    });
    const strict = { ...school, toeflMinimum: "100 iBT; No waiver" };
    const r = schoolReadiness(prepared, strict, null);
    expect(stepOf(r, "toefl")).toMatchObject({ state: "not_met", earned: 0 });
    expect(r.percent).toBe(51); // 100 - 9 (TOEFL) - 40 (application)
  });

  it("counts a taken TOEFL only once a score is entered", () => {
    const noScore = { ...prepared, toeflIbtScore: null, toeflBandScore: null };
    for (const r of [
      preparationReadiness(noScore),
      schoolReadiness(noScore, school, null),
    ]) {
      expect(stepOf(r, "toefl")).toMatchObject({
        state: "in_progress",
        earned: 0,
        note: "Taken: add your score to count it.",
      });
    }
    expect(preparationReadiness(noScore).percent).toBe(85); // 100 - TOEFL 15
  });

  it("counts a taken TOEFL only once a score is entered", () => {
    const noScore = { ...prepared, toeflIbtScore: null, toeflBandScore: null };
    for (const r of [
      preparationReadiness(noScore),
      schoolReadiness(noScore, school, null),
    ]) {
      expect(stepOf(r, "toefl")).toMatchObject({
        state: "in_progress",
        earned: 0,
        note: "Taken: add your score to count it.",
      });
    }
    expect(preparationReadiness(noScore).percent).toBe(85); // 100 - TOEFL 15
  });

  it("does not count a WES evaluation at a school that accepts ECE only", () => {
    const eceOnly = {
      ...school,
      credentialEvaluation: "ECE course-by-course only (WES not accepted)",
    };
    const step = stepOf(
      schoolReadiness(
        {
          ...prepared,
          eceStatus: "not_started",
          eceGpa: null,
          wesStatus: "completed",
          wesGpa: 3.2,
        },
        eceOnly,
        null,
      ),
      "credential",
    );
    expect(step).toMatchObject({
      state: "not_met",
      note: expect.stringContaining("accepts ECE only"),
    });
  });

  it("uses ECE at an ECE-only school when the applicant has both evaluations", () => {
    const eceOnly = {
      ...school,
      credentialEvaluation: "ECE course-by-course only (WES not accepted)",
    };
    const both = { ...prepared, wesStatus: "completed" as const, wesGpa: 3.8 };
    expect(
      stepOf(schoolReadiness(both, eceOnly, null), "credential"),
    ).toMatchObject({
      state: "done",
      note: "Accepts ECE.",
    });
    // With an ECE GPA minimum, the ECE GPA is what counts, not the higher WES one.
    const eceMin = {
      ...school,
      credentialEvaluation: "ECE only; Minimum GPA of 3.50",
    };
    expect(
      stepOf(schoolReadiness(both, eceMin, null), "credential").state,
    ).toBe("not_met");
    // A school accepting either uses the better GPA.
    const either = {
      ...school,
      credentialEvaluation: "ECE or WES; Minimum GPA of 3.50",
    };
    expect(
      stepOf(schoolReadiness(both, either, null), "credential"),
    ).toMatchObject({
      state: "done",
      note: "Accepts ECE or WES. Your GPA 3.8 meets the 3.5 minimum.",
    });
  });

  it("shows an accepted evaluation in progress, and one that won't count", () => {
    const eceOnly = { ...school, credentialEvaluation: "ECE only" };
    const inProgress = {
      ...prepared,
      eceStatus: "in_progress" as const,
      eceGpa: null,
    };
    expect(
      stepOf(schoolReadiness(inProgress, eceOnly, null), "credential"),
    ).toMatchObject({
      state: "in_progress",
      note: "ECE in progress (this school accepts ECE only).",
    });
    const wesStarted = {
      ...inProgress,
      eceStatus: "not_started" as const,
      wesStatus: "in_progress" as const,
    };
    expect(
      stepOf(schoolReadiness(wesStarted, eceOnly, null), "credential").state,
    ).toBe("not_met");
  });

  it("fills the CAAPID step a quarter for each section checked", () => {
    const half = { ...blank, caapidBoard: true, caapidToefl: true };
    const step = preparationReadiness(half).steps.find(
      (s) => s.key === "caapid",
    )!;
    expect(step).toMatchObject({
      state: "in_progress",
      earned: 5,
      note: "Checked: Board exams, TOEFL · Still to check: Credential evaluation, Documents",
    });
    expect(
      preparationReadiness({ ...blank, ...allCaapid }).steps.find(
        (s) => s.key === "caapid",
      )!.state,
    ).toBe("done");
  });

  it("checks the U.S. GPA against the school's minimum", () => {
    const minGpa = {
      ...school,
      credentialEvaluation: "ECE only; Minimum GPA of 3.50",
    };
    expect(
      stepOf(schoolReadiness(prepared, minGpa, null), "credential").state,
    ).toBe("not_met");
  });

  it("requires the DAT where the school does", () => {
    const dat = {
      ...school,
      boardExam:
        "DAT required (not waived); NBDE or INBDE report accepted but not required",
    };
    expect(stepOf(schoolReadiness(prepared, dat, null), "board").state).toBe(
      "todo",
    );
    expect(
      stepOf(
        schoolReadiness({ ...prepared, datPassed: true }, dat, null),
        "board",
      ).state,
    ).toBe("done");
  });

  it("uses the school's number of letters", () => {
    const two = {
      ...school,
      lettersOfRecommendation: "2: dean and one faculty member",
    };
    const docs = stepOf(
      schoolReadiness({ ...prepared, lettersCount: 2 }, two, null),
      "documents",
    );
    expect(docs).toMatchObject({ state: "done", earned: 12 }); // 20, scaled to 60
  });
});
