import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/schools/queries", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/schools/queries")>();
  return {
    ...actual,
    listSchools: vi.fn(),
    listStates: vi.fn(),
    getSchoolBySlug: vi.fn(),
  };
});

vi.mock("../src/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/auth/session")>();
  return { ...actual, getSessionUser: vi.fn() };
});

import { createApp } from "../src/app";
import { getSessionUser, SESSION_COOKIE } from "../src/auth/session";
import {
  getSchoolBySlug,
  listSchools,
  listStates,
} from "../src/schools/queries";

const app = createApp();
const cookie = `${SESSION_COOKIE}=token`;

const summary = {
  slug: "ucla-school-of-dentistry",
  name: "UCLA School of Dentistry",
  university: "University of California, Los Angeles",
  city: "Los Angeles",
  state: "California",
  programType: "DDS" as const,
  programDuration: "4 years (45 months)",
  tuitionFees: "2026-27 tuition; $108,786 per year",
  internationalDentistProgram: "Yes - PPID",
  programName: "Professional Program for International Dentists (PPID)",
  acceptsInternational: "Yes",
  deadlineDate: "2026-06-30",
  classStart: "",
  abbreviations: "UCLA",
};

const get = (url: string) => request(app).get(url).set("Cookie", cookie);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSessionUser).mockResolvedValue({
    termsUpToDate: true,
    emailVerified: true,
    plan: "premium" as const,
    id: "u1",
    name: "Test User",
    email: "test@example.com",
    role: "user",
  });
  vi.mocked(listSchools).mockResolvedValue([]);
  vi.mocked(listStates).mockResolvedValue([]);
});

describe("authentication", () => {
  it("returns 401 from both endpoints when nobody is signed in", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(null);

    const list = await request(app).get("/api/schools");
    const detail = await request(app).get(
      "/api/schools/ucla-school-of-dentistry",
    );

    expect(list.status).toBe(401);
    expect(detail.status).toBe(401);
    expect(listSchools).not.toHaveBeenCalled();
    expect(getSchoolBySlug).not.toHaveBeenCalled();
  });
});

describe("GET /api/schools", () => {
  it("returns schools and states from the database layer", async () => {
    vi.mocked(listSchools).mockResolvedValue([summary]);
    vi.mocked(listStates).mockResolvedValue(["California"]);

    const res = await get("/api/schools");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      count: 1,
      schools: [summary],
      states: ["California"],
    });
  });

  it("passes search and state filters through", async () => {
    await get("/api/schools?q=%20ucla%20&state=California");
    expect(listSchools).toHaveBeenCalledWith({
      q: "ucla",
      state: "California",
    });
  });

  it("passes the international dentist program filter through", async () => {
    await get("/api/schools?intl=yes");
    expect(listSchools).toHaveBeenCalledWith({ intl: "yes" });
  });

  it("passes the international applicants filter through", async () => {
    await get("/api/schools?visa=no");
    expect(listSchools).toHaveBeenCalledWith({ visa: "no" });
  });

  it("rejects an unknown international applicants value", async () => {
    const res = await get("/api/schools?visa=maybe");
    expect(res.status).toBe(400);
    expect(listSchools).not.toHaveBeenCalled();
  });

  it("rejects an unknown international filter value", async () => {
    const res = await get("/api/schools?intl=maybe");
    expect(res.status).toBe(400);
    expect(listSchools).not.toHaveBeenCalled();
  });

  it("rejects an overly long search term", async () => {
    const res = await get(`/api/schools?q=${"a".repeat(150)}`);
    expect(res.status).toBe(400);
    expect(listSchools).not.toHaveBeenCalled();
  });
});

describe("GET /api/schools/:slug", () => {
  it("returns the school when found", async () => {
    const school = {
      ...summary,
      tuitionFees: "2026-27 | Per year | $1",
      applicationDeadline: "December 1",
      admissionRequirements: "DAT",
      officialWebsite: "https://dentistry.ucla.edu",
      zipCode: "90095",
      address: "10833 Le Conte Ave, Los Angeles, California",
      programName: "Professional Program for International Dentists (PPID)",
      boardExam: "NBDE Part I and II, or INBDE",
      toeflMinimum: "95 or 5.0",
      lettersOfRecommendation: "3",
      credentialEvaluation: "ECE",
      whoCanApply: "International applicants accepted",
      otherRequirements: "-",
      officialProgramPage: "https://dentistry.ucla.edu/ppid",
      howChecked: "Official program page read Nov 20, 2026",
      lastChecked: "2026-11-20",
    };
    vi.mocked(getSchoolBySlug).mockResolvedValue(school);

    const res = await get("/api/schools/ucla-school-of-dentistry");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ school });
    expect(getSchoolBySlug).toHaveBeenCalledWith("ucla-school-of-dentistry");
  });

  it("returns 404 for an unknown school", async () => {
    vi.mocked(getSchoolBySlug).mockResolvedValue(null);
    const res = await get("/api/schools/no-such-school");
    expect(res.status).toBe(404);
  });

  it("returns 404 without querying for a malformed slug", async () => {
    const res = await get("/api/schools/Bad_Slug!");
    expect(res.status).toBe(404);
    expect(getSchoolBySlug).not.toHaveBeenCalled();
  });
});

describe("other routes", () => {
  it("reports health without signing in", async () => {
    const res = await request(app).get("/api/health");
    expect(res.body).toEqual({ status: "ok" });
  });

  it("sends security headers with every answer", async () => {
    for (const path of ["/api/health", "/api/nope"]) {
      const res = await request(app).get(path);
      expect(res.headers["content-security-policy"]).toBe(
        "default-src 'none'; frame-ancestors 'none'",
      );
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["x-frame-options"]).toBe("DENY");
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
      expect(res.headers["x-powered-by"]).toBeUndefined();
    }
  });

  it("returns JSON 404 for unknown endpoints", async () => {
    const res = await request(app).get("/api/nope");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Not found." });
  });
});
