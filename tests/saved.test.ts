import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/saved/queries", () => ({
  listSavedSchools: vi.fn(),
  saveSchool: vi.fn(),
  unsaveSchool: vi.fn(),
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
  listSavedSchools,
  saveSchool,
  unsaveSchool,
} from "../src/saved/queries";

const app = createApp();
const cookie = `${SESSION_COOKIE}=token`;
const slug = "university-of-california-los-angeles-school-of-dentistry";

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
  vi.mocked(listSavedSchools).mockResolvedValue([]);
  vi.mocked(saveSchool).mockResolvedValue(true);
});

describe("saved schools", () => {
  it("requires a signed-in user for every endpoint", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(null);
    const responses = await Promise.all([
      request(app).get("/api/saved"),
      request(app).put(`/api/saved/${slug}`),
      request(app).delete(`/api/saved/${slug}`),
    ]);
    expect(responses.map((r) => r.status)).toEqual([401, 401, 401]);
    expect(listSavedSchools).not.toHaveBeenCalled();
    expect(saveSchool).not.toHaveBeenCalled();
    expect(unsaveSchool).not.toHaveBeenCalled();
  });

  it("lists only the signed-in user's saved schools", async () => {
    const school = {
      slug,
      name: "UCLA School of Dentistry",
      university: "University of California, Los Angeles",
      city: "Los Angeles",
      state: "California",
      programType: "DDS" as const,
      programDuration: "25 months",
      tuitionFees: "Not published",
      internationalDentistProgram: "Yes - PPID",
      programName: "PPID",
      acceptsInternational: "Yes",
      deadlineDate: "2026-06-30",
      classStart: "",
      abbreviations: "UCLA",
    };
    vi.mocked(listSavedSchools).mockResolvedValue([school]);

    const res = await request(app).get("/api/saved").set("Cookie", cookie);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ count: 1, schools: [school] });
    expect(listSavedSchools).toHaveBeenCalledWith("u1");
  });

  it("saves a school for the signed-in user", async () => {
    const res = await request(app)
      .put(`/api/saved/${slug}`)
      .set("Cookie", cookie);
    expect(res.status).toBe(204);
    expect(saveSchool).toHaveBeenCalledWith("u1", slug);
  });

  it("returns 404 when saving an unknown school", async () => {
    vi.mocked(saveSchool).mockResolvedValue(false);
    const res = await request(app)
      .put("/api/saved/no-such-school")
      .set("Cookie", cookie);
    expect(res.status).toBe(404);
  });

  it("removes a school for the signed-in user", async () => {
    const res = await request(app)
      .delete(`/api/saved/${slug}`)
      .set("Cookie", cookie);
    expect(res.status).toBe(204);
    expect(unsaveSchool).toHaveBeenCalledWith("u1", slug);
  });

  it("rejects a malformed slug without touching the database", async () => {
    const put = await request(app)
      .put("/api/saved/Bad_Slug!")
      .set("Cookie", cookie);
    const del = await request(app)
      .delete("/api/saved/Bad_Slug!")
      .set("Cookie", cookie);
    expect([put.status, del.status]).toEqual([404, 404]);
    expect(saveSchool).not.toHaveBeenCalled();
    expect(unsaveSchool).not.toHaveBeenCalled();
  });
});
