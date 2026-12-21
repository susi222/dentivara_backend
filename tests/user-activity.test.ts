import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * What applicants do in the app is in the activity log, with a detail line naming the school,
 * profile fields or checklist item (never the values they typed).
 */

const db = {
  auditLog: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
};
vi.mock("../src/db", () => ({ getPrisma: () => db }));
vi.mock("../src/saved/queries", () => ({
  listSavedSchools: vi.fn(),
  saveSchool: vi.fn(async () => true),
  unsaveSchool: vi.fn(),
}));
vi.mock("../src/applications/queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/applications/queries")>()),
  addApplication: vi.fn(async () => true),
  updateApplication: vi.fn(async () => true),
  removeApplication: vi.fn(),
}));
vi.mock("../src/interview/queries", () => ({
  getInterviewReadiness: vi.fn(),
  setQuestionTypeReady: vi.fn(async () => ({ percent: 0 })),
}));
vi.mock("../src/profile/queries", () => ({
  getProfile: vi.fn(),
  updateProfile: vi.fn(async () => ({ profile: {}, readiness: {} })),
  phoneTaken: vi.fn(async () => false),
}));
vi.mock("../src/audit/details", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/audit/details")>()),
  schoolName: vi.fn(async () => "UCLA School of Dentistry"),
}));
vi.mock("../src/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/auth/session")>();
  return { ...actual, getSessionUser: vi.fn() };
});

import { createApp } from "../src/app";
import {
  applicationChanges,
  profileFields,
  prepItemName,
} from "../src/audit/details";
import { recordActivity } from "../src/audit/log";
import { getSessionUser, SESSION_COOKIE } from "../src/auth/session";
import { BENCH_ITEM_IDS, QUESTION_TYPE_IDS } from "../src/interview/types";

const app = createApp();
const cookie = `${SESSION_COOKIE}=token`;
const slug = "ucla";
const me = {
  termsUpToDate: true,
  emailVerified: true,
  plan: "premium" as const,
  id: "u1",
  name: "Priya Sharma",
  email: "p@example.com",
  role: "user" as const,
};

/** The entries written to the log, as [action, detail]. */
function written() {
  return db.auditLog.create.mock.calls.map(([{ data }]) => [
    data.action,
    data.detail,
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSessionUser).mockResolvedValue(me);
  db.auditLog.findFirst.mockResolvedValue(null);
});

describe("applicant actions in the activity log", () => {
  it("saving and unsaving a school, with its name", async () => {
    await request(app).put(`/api/saved/${slug}`).set("Cookie", cookie);
    await request(app).delete(`/api/saved/${slug}`).set("Cookie", cookie);
    await vi.waitFor(() => expect(written()).toHaveLength(2));
    expect(written()).toEqual([
      ["school_saved", "UCLA School of Dentistry"],
      ["school_unsaved", "UCLA School of Dentistry"],
    ]);
    expect(db.auditLog.create.mock.calls[0][0].data).toEqual(
      expect.objectContaining({
        actorId: "u1",
        actorName: "Priya Sharma",
        actorRole: "user",
      }),
    );
  });

  it("adding, updating and removing an application", async () => {
    await request(app).put(`/api/applications/${slug}`).set("Cookie", cookie);
    await vi.waitFor(() => expect(written()).toHaveLength(1));
    await request(app)
      .patch(`/api/applications/${slug}`)
      .set("Cookie", cookie)
      .send({ submitted: true, decision: "accepted" });
    await vi.waitFor(() => expect(written()).toHaveLength(2));
    await request(app)
      .delete(`/api/applications/${slug}`)
      .set("Cookie", cookie);
    await vi.waitFor(() => expect(written()).toHaveLength(3));
    expect(written()).toEqual([
      ["application_added", "UCLA School of Dentistry"],
      [
        "application_updated",
        "UCLA School of Dentistry: application submitted; decision: accepted",
      ],
      ["application_removed", "UCLA School of Dentistry"],
    ]);
  });

  it("interview prep and profile changes, by name only", async () => {
    await request(app)
      .put("/api/interview-prep/clinical")
      .set("Cookie", cookie)
      .send({ ready: true });
    await request(app)
      .patch("/api/profile")
      .set("Cookie", cookie)
      .send({ phone: "+1 202 555 0123", toeflIbtScore: 105 });
    await vi.waitFor(() => expect(written()).toHaveLength(2));
    expect(written()).toEqual([
      [
        "interview_prep_updated",
        "Clinical and case-based questions: marked ready",
      ],
      ["profile_updated", "phone, TOEFL iBT score"],
    ]);
    // The values typed are not in the log.
    expect(JSON.stringify(db.auditLog.create.mock.calls)).not.toContain("555");
    expect(JSON.stringify(db.auditLog.create.mock.calls)).not.toContain("105");
  });

  it("nothing is logged for a failed request", async () => {
    await request(app)
      .patch("/api/profile")
      .set("Cookie", cookie)
      .send({ toeflIbtScore: 500 });
    await request(app).put("/api/saved/Bad Slug!").set("Cookie", cookie);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });
});

describe("recordActivity", () => {
  const actor = { id: "u1", name: "Priya Sharma", email: "p@example.com" };

  it("counts a repeat within a minute once (a double click)", async () => {
    db.auditLog.findFirst.mockResolvedValue({ id: "e1" });
    await recordActivity({ action: "school_saved", actor, detail: "UCLA" });
    expect(db.auditLog.create).not.toHaveBeenCalled();
    expect(db.auditLog.findFirst.mock.calls[0][0].where).toEqual(
      expect.objectContaining({
        action: "school_saved",
        actorId: "u1",
        detail: "UCLA",
      }),
    );
  });

  it("merges profile changes made within 10 minutes into one entry", async () => {
    db.auditLog.findFirst.mockResolvedValue({
      id: "e1",
      detail: "phone, TOEFL",
    });
    await recordActivity({
      action: "profile_updated",
      actor,
      detail: "TOEFL, time zone",
    });
    expect(db.auditLog.create).not.toHaveBeenCalled();
    expect(db.auditLog.update).toHaveBeenCalledWith({
      where: { id: "e1" },
      data: { detail: "phone, TOEFL, time zone", createdAt: expect.any(Date) },
    });
  });

  it("never breaks the request when the log can't be written", async () => {
    db.auditLog.create.mockRejectedValueOnce(new Error("down"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      recordActivity({ action: "logout", actor }),
    ).resolves.toBeUndefined();
    error.mockRestore();
  });
});

describe("detail lines", () => {
  it("names every profile field, application step and prep item", () => {
    expect(profileFields({ caapidDocuments: true, lettersCount: 3 })).toEqual([
      "CAAPID documents",
      "recommendation letters",
    ]);
    expect(
      applicationChanges({ invited: false, decision: null, noBenchTest: true }),
    ).toBe('unticked "invited to interview"; decision cleared; no bench test');
    for (const id of [...QUESTION_TYPE_IDS, ...BENCH_ITEM_IDS]) {
      expect(prepItemName(id)).toBeTruthy();
    }
  });
});
