import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/interview/queries", () => ({
  getInterviewReadiness: vi.fn(),
  setQuestionTypeReady: vi.fn(),
  setBenchCourse: vi.fn(),
}));
vi.mock("../src/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/auth/session")>();
  return { ...actual, getSessionUser: vi.fn() };
});

// The activity log and school names: no database in these tests.
vi.mock("../src/audit/log", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/audit/log")>()),
  recordActivity: vi.fn(async () => {}),
}));
vi.mock("../src/audit/details", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/audit/details")>()),
  schoolName: vi.fn(async (slug: string) => `School ${slug}`),
}));

import { createApp } from "../src/app";
import { getSessionUser, SESSION_COOKIE } from "../src/auth/session";
import {
  getInterviewReadiness,
  setBenchCourse,
  setQuestionTypeReady,
} from "../src/interview/queries";
import {
  BENCH_ITEM_IDS,
  interviewReadiness,
  isPrepItem,
  isQuestionType,
  QUESTION_TYPE_IDS,
} from "../src/interview/types";

const app = createApp();
const cookie = `${SESSION_COOKIE}=token`;
const state = { percent: 33, ready: ["personal", "behavioural"], total: 6 };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSessionUser).mockResolvedValue({
    termsUpToDate: true,
    emailVerified: true,
    plan: "premium" as const,
    id: "u1",
    name: "Priya Sharma",
    email: "p@example.com",
    role: "user",
  });
  vi.mocked(getInterviewReadiness).mockResolvedValue(state as never);
  vi.mocked(setQuestionTypeReady).mockResolvedValue(state as never);
  vi.mocked(setBenchCourse).mockResolvedValue(state as never);
});

describe("interviewReadiness", () => {
  it.each([
    [[], 0],
    [["personal"], 17],
    [["personal", "behavioural", "situational"], 50],
    [[...QUESTION_TYPE_IDS], 100],
  ])("%j -> %i%%", (stored, percent) => {
    expect(interviewReadiness(stored).percent).toBe(percent);
  });

  it("keeps page order and ignores ids that are no longer types", () => {
    expect(
      interviewReadiness(["situational", "retired-type", "personal"]),
    ).toEqual({
      percent: 33,
      ready: ["personal", "situational"],
      total: 6,
      bench: { percent: 0, ready: [], total: 6, course: "not_done" },
    });
  });

  it("scores the bench test checklist separately", () => {
    const result = interviewReadiness([
      "personal",
      "bench-timed-mock",
      "bench-class2-prep",
      "bench-retired-item",
    ]);
    expect(result.percent).toBe(17);
    expect(result.ready).toEqual(["personal"]);
    // 2 of 6 tasks, course not done: 2 of 8 parts (the course counts double).
    expect(result.bench).toEqual({
      percent: 25,
      ready: ["bench-class2-prep", "bench-timed-mock"],
      total: 6,
      course: "not_done",
    });
    // Every task but no course: 6 of 8.
    expect(interviewReadiness([...BENCH_ITEM_IDS]).bench.percent).toBe(75);
    expect(
      interviewReadiness([...BENCH_ITEM_IDS, "bench-course"]).bench.percent,
    ).toBe(100);
    expect(interviewReadiness([...BENCH_ITEM_IDS]).percent).toBe(0);
  });

  it.each([
    [[], "not_done", 0],
    [["bench-course-in-progress"], "in_progress", 13],
    [["bench-course"], "done", 25],
    [
      ["bench-course-in-progress", "bench-class2-prep", "bench-class3-prep"],
      "in_progress",
      38,
    ],
    [["bench-course", "bench-course-in-progress"], "done", 25],
  ] as const)(
    "the required course counts double: %j -> %s, %i%%",
    (stored, course, percent) => {
      const { bench } = interviewReadiness([...stored]);
      expect(bench.course).toBe(course);
      expect(bench.percent).toBe(percent);
    },
  );

  it("recognises only the six types", () => {
    expect(QUESTION_TYPE_IDS).toHaveLength(6);
    expect(isQuestionType("behavioural")).toBe(true);
    expect(isQuestionType("constructor")).toBe(false);
    expect(isQuestionType("")).toBe(false);
    expect(isQuestionType("bench-crown-prep")).toBe(false);
    expect(isPrepItem("bench-crown-prep")).toBe(true);
    expect(isPrepItem("behavioural")).toBe(true);
    expect(isPrepItem("bench-astrology")).toBe(false);
  });
});

describe("/api/interview-prep", () => {
  it("requires a signed-in user", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(null);
    const responses = await Promise.all([
      request(app).get("/api/interview-prep"),
      request(app).put("/api/interview-prep/personal").send({ ready: true }),
    ]);
    expect(responses.map((r) => r.status)).toEqual([401, 401]);
    expect(getInterviewReadiness).not.toHaveBeenCalled();
    expect(setQuestionTypeReady).not.toHaveBeenCalled();
  });

  it("returns the signed-in user's readiness", async () => {
    const res = await request(app)
      .get("/api/interview-prep")
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(state);
    expect(getInterviewReadiness).toHaveBeenCalledWith("u1");
  });

  it("marks a type as ready or not", async () => {
    const res = await request(app)
      .put("/api/interview-prep/behavioural")
      .set("Cookie", cookie)
      .send({ ready: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(state);
    expect(setQuestionTypeReady).toHaveBeenCalledWith(
      "u1",
      "behavioural",
      true,
    );

    await request(app)
      .put("/api/interview-prep/behavioural")
      .set("Cookie", cookie)
      .send({ ready: false });
    expect(setQuestionTypeReady).toHaveBeenLastCalledWith(
      "u1",
      "behavioural",
      false,
    );
  });

  it("marks a bench test item as ready", async () => {
    const res = await request(app)
      .put("/api/interview-prep/bench-crown-prep")
      .set("Cookie", cookie)
      .send({ ready: true });
    expect(res.status).toBe(200);
    expect(setQuestionTypeReady).toHaveBeenCalledWith(
      "u1",
      "bench-crown-prep",
      true,
    );
  });

  it("sets the bench test prep course to not done, in progress or done", async () => {
    for (const status of ["in_progress", "done", "not_done"] as const) {
      const res = await request(app)
        .put("/api/interview-prep/bench-course")
        .set("Cookie", cookie)
        .send({ status });
      expect(res.status).toBe(200);
      expect(setBenchCourse).toHaveBeenLastCalledWith("u1", status);
    }
    for (const body of [{}, { status: "started" }, { ready: true }]) {
      const res = await request(app)
        .put("/api/interview-prep/bench-course")
        .set("Cookie", cookie)
        .send(body);
      expect(res.status).toBe(400);
    }
    expect(setBenchCourse).toHaveBeenCalledTimes(3);
    expect(setQuestionTypeReady).not.toHaveBeenCalled();
  });

  it("rejects an unknown type or a bad body", async () => {
    const unknown = await request(app)
      .put("/api/interview-prep/astrology")
      .set("Cookie", cookie)
      .send({ ready: true });
    expect(unknown.status).toBe(404);

    for (const body of [{}, { ready: "yes" }, { ready: true, extra: 1 }]) {
      const res = await request(app)
        .put("/api/interview-prep/personal")
        .set("Cookie", cookie)
        .send(body);
      expect(res.status).toBe(400);
    }
    expect(setQuestionTypeReady).not.toHaveBeenCalled();
  });
});
