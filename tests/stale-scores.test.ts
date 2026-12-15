import { describe, expect, it } from "vitest";
import { withoutStaleScores } from "../src/profile/queries";

const taken = {
  toeflStatus: "done",
  eceStatus: "completed",
  wesStatus: "completed",
};
const notYet = {
  toeflStatus: "scheduled",
  eceStatus: "in_progress",
  wesStatus: "not_started",
};

describe("withoutStaleScores", () => {
  it("keeps scores and GPAs once the TOEFL is taken and the evaluation completed", () => {
    const changes = {
      toeflIbtScore: 95,
      toeflBandScore: 5,
      eceGpa: 3.2,
      wesGpa: 3.4,
    };
    expect(withoutStaleScores(changes, taken)).toEqual(changes);
  });

  it("clears the TOEFL scores when the TOEFL is no longer taken", () => {
    expect(withoutStaleScores({ toeflStatus: "preparing" }, taken)).toEqual({
      toeflStatus: "preparing",
      toeflIbtScore: null,
      toeflBandScore: null,
    });
  });

  it("does not store a score or GPA sent before the test is taken", () => {
    expect(
      withoutStaleScores(
        { toeflBandScore: 3.5, eceGpa: 3.1, wesGpa: 3 },
        notYet,
      ),
    ).toEqual({
      toeflIbtScore: null,
      toeflBandScore: null,
      eceGpa: null,
      wesGpa: null,
    });
  });

  it("keeps a score sent together with the change to taken", () => {
    expect(
      withoutStaleScores(
        { toeflStatus: "done", toeflIbtScore: 88 },
        { ...taken, toeflStatus: "scheduled" },
      ),
    ).toEqual({ toeflStatus: "done", toeflIbtScore: 88 });
  });

  it("clears a GPA when its evaluation goes back to in progress", () => {
    expect(withoutStaleScores({ wesStatus: "in_progress" }, taken)).toEqual({
      wesStatus: "in_progress",
      wesGpa: null,
    });
  });
});
