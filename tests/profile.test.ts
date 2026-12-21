import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/profile/queries", () => ({
  getProfile: vi.fn(),
  updateProfile: vi.fn(),
  phoneTaken: vi.fn(),
}));
vi.mock("../src/applications/queries", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/applications/queries")>();
  return {
    ...actual,
    listApplications: vi.fn(),
    addApplication: vi.fn(),
    updateApplication: vi.fn(),
    removeApplication: vi.fn(),
    readinessForSchool: vi.fn(),
  };
});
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
import {
  addApplication,
  listApplications,
  readinessForSchool,
  updateApplication,
} from "../src/applications/queries";
import { getSessionUser, SESSION_COOKIE } from "../src/auth/session";
import { getProfile, phoneTaken, updateProfile } from "../src/profile/queries";

const app = createApp();
const cookie = `${SESSION_COOKIE}=token`;
const slug = "university-of-california-los-angeles-school-of-dentistry";
const result = { profile: { firstName: "Priya" }, readiness: { percent: 33 } };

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
  vi.mocked(getProfile).mockResolvedValue(result as never);
  vi.mocked(updateProfile).mockResolvedValue(result as never);
  vi.mocked(listApplications).mockResolvedValue([]);
  vi.mocked(addApplication).mockResolvedValue(true);
  vi.mocked(updateApplication).mockResolvedValue(true);
});

describe("profile and applications are private", () => {
  it("require a signed-in user", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(null);
    const responses = await Promise.all([
      request(app).get("/api/profile"),
      request(app).patch("/api/profile").send({ firstName: "X" }),
      request(app).get("/api/applications"),
      request(app).put(`/api/applications/${slug}`),
      request(app).get(`/api/readiness/${slug}`),
    ]);
    expect(responses.map((r) => r.status)).toEqual([401, 401, 401, 401, 401]);
    expect(getProfile).not.toHaveBeenCalled();
  });
});

describe("GET/PATCH /api/profile", () => {
  it("returns the signed-in user's profile and readiness", async () => {
    const res = await request(app).get("/api/profile").set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(result);
    expect(getProfile).toHaveBeenCalledWith("u1");
  });

  it("saves valid changes, turning cleared fields into null", async () => {
    const res = await request(app)
      .patch("/api/profile")
      .set("Cookie", cookie)
      .send({
        firstName: " Priya ",
        gender: "",
        toeflIbtScore: 95,
        state: "Texas",
        caapidBoard: true,
      });
    expect(res.status).toBe(200);
    expect(updateProfile).toHaveBeenCalledWith("u1", {
      firstName: "Priya",
      gender: null,
      toeflIbtScore: 95,
      state: "Texas",
      caapidBoard: true,
    });
  });

  it.each([[""], ["   "], [null]])(
    "requires a phone number: %j can't replace it",
    async (phone) => {
      const res = await request(app)
        .patch("/api/profile")
        .set("Cookie", cookie)
        .send({ phone });
      expect(res.status).toBe(400);
      expect(res.body.errors.phone).toEqual(["Enter your phone number."]);
      expect(updateProfile).not.toHaveBeenCalled();
    },
  );

  it("saves a phone number, and other fields without one", async () => {
    let res = await request(app)
      .patch("/api/profile")
      .set("Cookie", cookie)
      .send({ phone: " +91 98765 43210 " });
    expect(res.status).toBe(200);
    expect(updateProfile).toHaveBeenLastCalledWith("u1", {
      phone: "+91 98765 43210",
    });
    // Accounts from before the rule have no phone yet; their other changes still save.
    res = await request(app)
      .patch("/api/profile")
      .set("Cookie", cookie)
      .send({ state: "Texas" });
    expect(res.status).toBe(200);
  });

  it("refuses a phone number another account already uses", async () => {
    vi.mocked(phoneTaken).mockResolvedValue(true);
    const res = await request(app)
      .patch("/api/profile")
      .set("Cookie", cookie)
      .send({ phone: "+91 98765 43210" });
    expect(res.status).toBe(409);
    expect(res.body.errors.phone).toEqual([
      "An account with this phone number already exists. Log in instead, or use a different number.",
    ]);
    expect(phoneTaken).toHaveBeenCalledWith("+91 98765 43210", "u1");
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it("rejects invalid values with field errors", async () => {
    const res = await request(app)
      .patch("/api/profile")
      .set("Cookie", cookie)
      .send({
        firstName: "",
        toeflIbtScore: 130,
        toeflBandScore: 4.3,
        eceGpa: 5,
        timeZone: "Mars",
        state: "Atlantis",
        phone: "call me",
      });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.errors).sort()).toEqual(
      [
        "eceGpa",
        "timeZone",
        "firstName",
        "phone",
        "state",
        "toeflBandScore",
        "toeflIbtScore",
      ].sort(),
    );
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it("does not let the profile change the email or password", async () => {
    const res = await request(app)
      .patch("/api/profile")
      .set("Cookie", cookie)
      .send({ email: "new@example.com", passwordHash: "x" });
    expect(res.status).toBe(400);
    expect(updateProfile).not.toHaveBeenCalled();
  });
});

describe("/api/applications", () => {
  it("adds, updates and lists applications for the signed-in user", async () => {
    expect(
      (
        await request(app)
          .put(`/api/applications/${slug}`)
          .set("Cookie", cookie)
      ).status,
    ).toBe(204);
    expect(addApplication).toHaveBeenCalledWith("u1", slug);

    const patch = await request(app)
      .patch(`/api/applications/${slug}`)
      .set("Cookie", cookie)
      .send({ submitted: true, decision: "waitlisted" });
    expect(patch.status).toBe(204);
    expect(updateApplication).toHaveBeenCalledWith("u1", slug, {
      submitted: true,
      decision: "waitlisted",
    });

    const list = await request(app)
      .get("/api/applications")
      .set("Cookie", cookie);
    expect(list.body).toEqual({ count: 0, applications: [] });
  });

  it("returns 404 for unknown schools and schools not in the applications", async () => {
    vi.mocked(addApplication).mockResolvedValue(false);
    vi.mocked(updateApplication).mockResolvedValue(false);
    expect(
      (
        await request(app)
          .put(`/api/applications/no-such-school`)
          .set("Cookie", cookie)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .patch(`/api/applications/${slug}`)
          .set("Cookie", cookie)
          .send({ invited: true })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .put(`/api/applications/BAD SLUG`)
          .set("Cookie", cookie)
      ).status,
    ).toBe(404);
  });

  it("rejects unknown steps and invalid decisions", async () => {
    const res = await request(app)
      .patch(`/api/applications/${slug}`)
      .set("Cookie", cookie)
      .send({ decision: "maybe", hacked: true });
    expect(res.status).toBe(400);
    expect(updateApplication).not.toHaveBeenCalled();
  });

  it("returns readiness for one school, or 404", async () => {
    vi.mocked(readinessForSchool).mockResolvedValue({
      application: null,
      readiness: { percent: 60 },
    } as never);
    const ok = await request(app)
      .get(`/api/readiness/${slug}`)
      .set("Cookie", cookie);
    expect(ok.body.readiness.percent).toBe(60);
    vi.mocked(readinessForSchool).mockResolvedValue(null);
    expect(
      (await request(app).get(`/api/readiness/${slug}`).set("Cookie", cookie))
        .status,
    ).toBe(404);
  });
});
