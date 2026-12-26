import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/admin/queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/admin/queries")>();
  return {
    ...actual,
    listUsers: vi.fn(),
    adminStats: vi.fn(),
    exportUsers: vi.fn(),
    accountSummary: vi.fn(),
    suspendAccount: vi.fn(),
    reactivateAccount: vi.fn(),
    unlockAccount: vi.fn(),
    resetPassword: vi.fn(),
    deleteAccount: vi.fn(),
    getUser: vi.fn(),
    listStaff: vi.fn(),
    createAdmin: vi.fn(),
    deleteAdmin: vi.fn(),
    changeRole: vi.fn(),
    userRole: vi.fn(),
  };
});
vi.mock("../src/plans/queries", () => ({
  getPlanSummary: vi.fn().mockResolvedValue({
    plan: "free",
    startedAt: null,
    expiresAt: null,
    purchases: [],
  }),
  addPurchase: vi.fn(),
  endPurchase: vi.fn(),
}));
vi.mock("../src/audit/log", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/audit/log")>();
  return {
    ...actual,
    recordActivity: vi.fn(),
    listActivity: vi.fn(),
    allActivity: vi.fn(),
  };
});
vi.mock("../src/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/auth/session")>();
  return { ...actual, getSessionUser: vi.fn() };
});

import {
  accountSummary,
  adminStats,
  createAdmin,
  deleteAccount,
  exportUsers,
  reactivateAccount,
  resetPassword,
  suspendAccount,
  unlockAccount,
  deleteAdmin,
  changeRole,
  getUser,
  listStaff,
  listUsers,
  userRole,
} from "../src/admin/queries";
import { createApp } from "../src/app";
import { allActivity, listActivity, recordActivity } from "../src/audit/log";
import { getSessionUser, SESSION_COOKIE } from "../src/auth/session";
import type { Role } from "../src/generated/prisma/client";

const app = createApp();
const cookie = `${SESSION_COOKIE}=token`;
const newAdmin = {
  firstName: "Asha",
  lastName: "Rao",
  email: "Asha@Example.com",
  password: "dental2026",
};

function signedInAs(role: Role, id = "me") {
  vi.mocked(getSessionUser).mockResolvedValue({
    termsUpToDate: true,
    emailVerified: true,
    plan: "premium" as const,
    id,
    name: "Signed In",
    email: "me@example.com",
    role,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listUsers).mockResolvedValue({
    users: [],
    total: 0,
    page: 1,
    pageSize: 20,
  } as never);
  vi.mocked(getUser).mockResolvedValue({
    user: {
      id: "u2",
      profile: {
        firstName: "Priya",
        lastName: "Sharma",
        email: "p@example.com",
      },
    },
  } as never);
  vi.mocked(listStaff).mockResolvedValue([]);
  vi.mocked(createAdmin).mockResolvedValue({ id: "a1" } as never);
  vi.mocked(userRole).mockResolvedValue("admin");
  vi.mocked(deleteAdmin).mockResolvedValue({
    id: "a1",
    firstName: "Asha",
    lastName: "Rao",
    email: "asha@example.com",
  });
  vi.mocked(listActivity).mockResolvedValue({
    entries: [],
    total: 0,
    page: 1,
    pageSize: 30,
  });
});

describe("users list: admins and super admins only", () => {
  it("requires a signed-in user", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(null);
    expect((await request(app).get("/api/admin/users")).status).toBe(401);
    expect(listUsers).not.toHaveBeenCalled();
  });

  it("refuses applicants", async () => {
    signedInAs("user");
    const responses = await Promise.all([
      request(app).get("/api/admin/users").set("Cookie", cookie),
      request(app).get("/api/admin/users/u2").set("Cookie", cookie),
      request(app).get("/api/admin/staff").set("Cookie", cookie),
    ]);
    expect(responses.map((r) => r.status)).toEqual([403, 403, 403]);
  });

  it.each(["admin", "super_admin"] as const)(
    "lets %s list, search and page users",
    async (role) => {
      signedInAs(role);
      const res = await request(app)
        .get("/api/admin/users?q=priya&page=2")
        .set("Cookie", cookie);
      expect(res.status).toBe(200);
      expect(listUsers).toHaveBeenCalledWith({ q: "priya", page: 2 });
    },
  );

  it("passes filters and sort through", async () => {
    signedInAs("admin");
    const res = await request(app)
      .get(
        "/api/admin/users?state=California&readiness=50-74&inbde=done&toefl=not_started&applying=yes&joined=30&sort=last_active",
      )
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(listUsers).toHaveBeenCalledWith({
      state: "California",
      readiness: "50-74",
      inbde: "done",
      toefl: "not_started",
      applying: "yes",
      joined: "30",
      sort: "last_active",
    });
  });

  it("rejects unknown filter values", async () => {
    signedInAs("admin");
    for (const query of ["readiness=1-2", "sort=email", "applying=maybe"]) {
      const res = await request(app)
        .get(`/api/admin/users?${query}`)
        .set("Cookie", cookie);
      expect(res.status).toBe(400);
    }
  });

  it("rejects a bad page or an over-long search", async () => {
    signedInAs("admin");
    for (const query of ["page=0", "page=abc", `q=${"a".repeat(101)}`]) {
      const res = await request(app)
        .get(`/api/admin/users?${query}`)
        .set("Cookie", cookie);
      expect(res.status).toBe(400);
    }
  });

  it("shows one applicant, or 404", async () => {
    signedInAs("admin");
    expect(
      (await request(app).get("/api/admin/users/u2").set("Cookie", cookie))
        .status,
    ).toBe(200);
    vi.mocked(getUser).mockResolvedValue(null);
    expect(
      (await request(app).get("/api/admin/users/x").set("Cookie", cookie))
        .status,
    ).toBe(404);
  });
});

describe("GET /api/admin/stats", () => {
  const stats = {
    applicants: 2,
    newThisWeek: 2,
    signedInToday: 1,
    applying: 0,
    averageReadiness: 18,
    plans: { free: 2, monthly: 0, yearly: 1, pro: 0, premium: 0 },
    endingSoon: 1,
    services: {
      interview_prep: 0,
      mock_interview: 2,
      bench_prep: 0,
      documents: 1,
      caapid_filing: 0,
    },
  };

  it("gives admins the figures across all applicants", async () => {
    vi.mocked(adminStats).mockResolvedValue(stats);
    signedInAs("admin");
    const res = await request(app)
      .get("/api/admin/stats")
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(stats);
  });

  it("is refused to applicants", async () => {
    signedInAs("user");
    expect(
      (await request(app).get("/api/admin/stats").set("Cookie", cookie)).status,
    ).toBe(403);
    expect(adminStats).not.toHaveBeenCalled();
  });
});

describe("admin accounts: super admins only", () => {
  const add = (body: object) =>
    request(app).post("/api/admin/staff").set("Cookie", cookie).send(body);
  const remove = (id: string) =>
    request(app).delete(`/api/admin/staff/${id}`).set("Cookie", cookie);

  it("is refused to admins", async () => {
    signedInAs("admin");
    expect(
      (await request(app).get("/api/admin/staff").set("Cookie", cookie)).status,
    ).toBe(403);
    expect((await add(newAdmin)).status).toBe(403);
    expect((await remove("a1")).status).toBe(403);
    expect(createAdmin).not.toHaveBeenCalled();
    expect(deleteAdmin).not.toHaveBeenCalled();
  });

  it("lists admins for a super admin", async () => {
    signedInAs("super_admin");
    const res = await request(app)
      .get("/api/admin/staff")
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ staff: [] });
  });

  it("adds an admin (email lower-cased)", async () => {
    signedInAs("super_admin");
    const res = await add(newAdmin);
    expect(res.status).toBe(201);
    expect(createAdmin).toHaveBeenCalledWith({
      ...newAdmin,
      email: "asha@example.com",
    });
  });

  it("rejects bad details, a weak password, extra fields and used emails", async () => {
    signedInAs("super_admin");
    for (const body of [
      {},
      { ...newAdmin, email: "not-an-email" },
      { ...newAdmin, password: "short1" },
      { ...newAdmin, role: "super_admin" },
    ]) {
      expect((await add(body)).status).toBe(400);
    }
    expect(createAdmin).not.toHaveBeenCalled();
    vi.mocked(createAdmin).mockResolvedValue(null);
    expect((await add(newAdmin)).status).toBe(409);
  });

  it("removes an admin, but never yourself or a super admin", async () => {
    signedInAs("super_admin", "me");
    expect((await remove("a1")).status).toBe(204);
    expect(deleteAdmin).toHaveBeenCalledWith("a1");

    expect((await remove("me")).status).toBe(403);
    vi.mocked(userRole).mockResolvedValue("super_admin");
    expect((await remove("s2")).status).toBe(403);
    vi.mocked(userRole).mockResolvedValue("user");
    expect((await remove("u2")).status).toBe(404);
    vi.mocked(userRole).mockResolvedValue(null);
    expect((await remove("nobody")).status).toBe(404);
    expect(deleteAdmin).toHaveBeenCalledTimes(1);
  });
});

describe("activity log", () => {
  const actions = () =>
    vi.mocked(recordActivity).mock.calls.map(([entry]) => ({
      action: entry.action,
      actor: entry.actor?.id,
      target: entry.target?.email,
    }));

  it("records an admin opening an applicant's profile", async () => {
    vi.mocked(getUser).mockResolvedValue({
      user: {
        id: "u2",
        profile: {
          firstName: "Priya",
          lastName: "Sharma",
          email: "p@example.com",
        },
      },
    } as never);
    signedInAs("admin", "admin1");
    await request(app).get("/api/admin/users/u2").set("Cookie", cookie);
    expect(actions()).toEqual([
      { action: "user_viewed", actor: "admin1", target: "p@example.com" },
    ]);
  });

  it("doesn't record a profile that wasn't found, or the list itself", async () => {
    signedInAs("admin");
    vi.mocked(getUser).mockResolvedValue(null);
    await request(app).get("/api/admin/users/x").set("Cookie", cookie);
    await request(app).get("/api/admin/users").set("Cookie", cookie);
    expect(recordActivity).not.toHaveBeenCalled();
  });

  it("records admins being added and removed", async () => {
    signedInAs("super_admin", "boss");
    vi.mocked(createAdmin).mockResolvedValue({
      id: "a1",
      firstName: "Asha",
      lastName: "Rao",
      email: "asha@example.com",
    } as never);
    await request(app)
      .post("/api/admin/staff")
      .set("Cookie", cookie)
      .send({ ...newAdmin });
    await request(app).delete("/api/admin/staff/a1").set("Cookie", cookie);
    expect(actions()).toEqual([
      { action: "admin_added", actor: "boss", target: "asha@example.com" },
      { action: "admin_removed", actor: "boss", target: "asha@example.com" },
    ]);
  });

  it("can be read by super admins only", async () => {
    signedInAs("admin");
    expect(
      (await request(app).get("/api/admin/activity").set("Cookie", cookie))
        .status,
    ).toBe(403);
    signedInAs("user");
    expect(
      (await request(app).get("/api/admin/activity").set("Cookie", cookie))
        .status,
    ).toBe(403);
    signedInAs("super_admin");
    const res = await request(app)
      .get("/api/admin/activity?page=2&actions=admin_login,admin_login_failed")
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(listActivity).toHaveBeenCalledWith({
      page: 2,
      actions: ["admin_login", "admin_login_failed"],
    });
  });

  it("filters by staff or applicants", async () => {
    signedInAs("super_admin");
    const res = await request(app)
      .get("/api/admin/activity?who=applicants&actions=user_login,logout")
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(listActivity).toHaveBeenLastCalledWith({
      actions: ["user_login", "logout"],
      who: "applicants",
    });
    expect(
      (
        await request(app)
          .get("/api/admin/activity?who=everyone")
          .set("Cookie", cookie)
      ).status,
    ).toBe(400);
  });

  it("shows one account's history to admins and super admins", async () => {
    vi.mocked(userRole).mockResolvedValue("user");
    for (const role of ["admin", "super_admin"] as const) {
      signedInAs(role);
      const res = await request(app)
        .get("/api/admin/users/u2/activity?page=3")
        .set("Cookie", cookie);
      expect(res.status).toBe(200);
      expect(listActivity).toHaveBeenLastCalledWith({ page: 3, userId: "u2" });
    }
    signedInAs("user");
    expect(
      (
        await request(app)
          .get("/api/admin/users/u2/activity")
          .set("Cookie", cookie)
      ).status,
    ).toBe(403);
    signedInAs("admin");
    expect(
      (
        await request(app)
          .get("/api/admin/users/u2/activity?page=0")
          .set("Cookie", cookie)
      ).status,
    ).toBe(400);
  });

  it("shows a staff account's history to super admins only", async () => {
    const history = (id: string) =>
      request(app).get(`/api/admin/users/${id}/activity`).set("Cookie", cookie);
    // A plain admin can't read what a super admin (or another admin) did.
    signedInAs("admin");
    for (const role of ["super_admin", "admin"] as const) {
      vi.mocked(userRole).mockResolvedValue(role);
      expect((await history("s1")).status).toBe(404);
    }
    expect(listActivity).not.toHaveBeenCalled();
    // A super admin can.
    signedInAs("super_admin");
    vi.mocked(userRole).mockResolvedValue("admin");
    expect((await history("a1")).status).toBe(200);
    expect(listActivity).toHaveBeenLastCalledWith({
      page: undefined,
      userId: "a1",
    });
    // No such account.
    vi.mocked(userRole).mockResolvedValue(null);
    expect((await history("gone")).status).toBe(404);
  });

  it("rejects unknown actions or a bad page", async () => {
    signedInAs("super_admin");
    for (const query of ["actions=delete_everything", "page=0"]) {
      const res = await request(app)
        .get(`/api/admin/activity?${query}`)
        .set("Cookie", cookie);
      expect(res.status).toBe(400);
    }
  });
});

describe("account actions (super admins only)", () => {
  const applicant = {
    id: "u2",
    role: "user" as const,
    firstName: "Priya",
    lastName: "Sharma",
    email: "p@example.com",
    suspendedAt: null as Date | null,
    emailVerifiedAt: new Date("2026-11-01") as Date | null,
    deletionRequestedAt: null as Date | null,
  };
  const post = (path: string, body?: object) =>
    request(app).post(path).set("Cookie", cookie).send(body);

  beforeEach(() => {
    vi.mocked(accountSummary).mockResolvedValue(applicant);
  });

  it("is refused to admins and applicants", async () => {
    for (const role of ["admin", "user"] as const) {
      signedInAs(role);
      const responses = await Promise.all([
        post("/api/admin/accounts/u2/suspend"),
        post("/api/admin/accounts/u2/reactivate"),
        post("/api/admin/accounts/u2/unlock"),
        post("/api/admin/accounts/u2/password", { password: "temp2026" }),
        request(app).delete("/api/admin/accounts/u2").set("Cookie", cookie),
      ]);
      expect(responses.map((r) => r.status)).toEqual([403, 403, 403, 403, 403]);
    }
    expect(suspendAccount).not.toHaveBeenCalled();
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it("suspends, reactivates, unlocks, resets and deletes, and logs each", async () => {
    signedInAs("super_admin", "boss");
    expect((await post("/api/admin/accounts/u2/suspend")).status).toBe(204);
    expect((await post("/api/admin/accounts/u2/reactivate")).status).toBe(204);
    expect((await post("/api/admin/accounts/u2/unlock")).status).toBe(204);
    expect(
      (await post("/api/admin/accounts/u2/password", { password: "temp2026" }))
        .status,
    ).toBe(204);
    expect(
      (
        await request(app)
          .delete("/api/admin/accounts/u2")
          .set("Cookie", cookie)
      ).status,
    ).toBe(204);
    expect(suspendAccount).toHaveBeenCalledWith("u2");
    expect(reactivateAccount).toHaveBeenCalledWith("u2");
    expect(unlockAccount).toHaveBeenCalledWith("u2");
    expect(resetPassword).toHaveBeenCalledWith("u2", "temp2026");
    expect(deleteAccount).toHaveBeenCalledWith(applicant);
    expect(
      vi
        .mocked(recordActivity)
        .mock.calls.map(([e]) => [e.action, e.target?.name, e.target?.email]),
    ).toEqual([
      ["account_suspended", "Priya Sharma", "p@example.com"],
      ["account_reactivated", "Priya Sharma", "p@example.com"],
      ["account_unlocked", "Priya Sharma", "p@example.com"],
      ["password_reset", "Priya Sharma", "p@example.com"],
      // A deleted applicant's name and email are not kept (GDPR right to erasure).
      ["account_deleted", "Deleted user", ""],
    ]);
  });

  it("works on admin accounts too, keeping a deleted admin's name in the log", async () => {
    signedInAs("super_admin", "boss");
    const admin = { ...applicant, role: "admin" as const };
    vi.mocked(accountSummary).mockResolvedValue(admin);
    expect((await post("/api/admin/accounts/a1/suspend")).status).toBe(204);
    expect(
      (
        await request(app)
          .delete("/api/admin/accounts/a1")
          .set("Cookie", cookie)
      ).status,
    ).toBe(204);
    expect(deleteAccount).toHaveBeenCalledWith(admin);
    expect(vi.mocked(recordActivity).mock.calls.at(-1)?.[0].target).toEqual(
      expect.objectContaining({ name: "Priya Sharma", email: "p@example.com" }),
    );
  });

  it("never touches yourself or another super admin", async () => {
    signedInAs("super_admin", "boss");
    expect((await post("/api/admin/accounts/boss/suspend")).status).toBe(403);
    vi.mocked(accountSummary).mockResolvedValue({
      ...applicant,
      role: "super_admin",
    });
    expect((await post("/api/admin/accounts/s2/suspend")).status).toBe(403);
    expect(
      (
        await request(app)
          .delete("/api/admin/accounts/s2")
          .set("Cookie", cookie)
      ).status,
    ).toBe(403);
    vi.mocked(accountSummary).mockResolvedValue(null);
    expect((await post("/api/admin/accounts/x/suspend")).status).toBe(404);
    expect(suspendAccount).not.toHaveBeenCalled();
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it("only accepts a valid temporary password", async () => {
    signedInAs("super_admin", "boss");
    for (const body of [{}, { password: "short1" }, { password: "nodigits" }]) {
      expect((await post("/api/admin/accounts/u2/password", body)).status).toBe(
        400,
      );
    }
    expect(resetPassword).not.toHaveBeenCalled();
  });
});

describe("CSV downloads", () => {
  it("lets an admin download the users list too, and logs it", async () => {
    vi.mocked(exportUsers).mockResolvedValue([]);
    signedInAs("admin");
    const res = await request(app)
      .get("/api/admin/users/export")
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(vi.mocked(recordActivity).mock.calls[0][0]).toMatchObject({
      action: "users_exported",
    });
    vi.mocked(recordActivity).mockClear();
  });

  it("downloads the filtered users as CSV and logs it", async () => {
    vi.mocked(exportUsers).mockResolvedValue([]);

    signedInAs("super_admin", "boss");
    const res = await request(app)
      .get("/api/admin/users/export?readiness=0-24&sort=name")
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toMatch(
      /attachment; filename="dentivara-users-\d{4}-\d{2}-\d{2}\.csv"/,
    );
    expect(res.text).toContain("First name,Last name,Email");
    expect(exportUsers).toHaveBeenCalledWith({
      readiness: "0-24",
      sort: "name",
    });
    expect(getUser).not.toHaveBeenCalled();
    expect(vi.mocked(recordActivity).mock.calls[0][0]).toMatchObject({
      action: "users_exported",
      target: { name: "0 users" },
    });
  });

  it("filters the activity log by person and dates, and downloads it", async () => {
    signedInAs("super_admin", "boss");
    await request(app)
      .get("/api/admin/activity?actor=a1&from=2026-11-01&to=2026-11-30")
      .set("Cookie", cookie);
    expect(listActivity).toHaveBeenCalledWith({
      page: undefined,
      actions: [],
      actorId: "a1",
      from: "2026-11-01",
      to: "2026-11-30",
    });

    vi.mocked(allActivity).mockResolvedValue([
      {
        id: "e1",
        action: "user_viewed",
        actorId: "a1",
        actorName: "Sam Jam",
        actorEmail: "sam@example.com",
        actorRole: "admin",
        targetId: "u2",
        targetName: "Priya Sharma",
        targetEmail: "p@example.com",
        detail: null,
        ip: "203.0.113.5",
        createdAt: new Date("2026-11-30T10:00:00Z"),
      },
    ]);
    const res = await request(app)
      .get("/api/admin/activity/export?actor=a1")
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.text).toContain(
      "2026-11-30T10:00:00.000Z,user_viewed,Sam Jam,sam@example.com,admin,Priya Sharma,p@example.com,,203.0.113.5",
    );
  });

  it("rejects bad dates", async () => {
    signedInAs("super_admin");
    const res = await request(app)
      .get("/api/admin/activity?from=yesterday")
      .set("Cookie", cookie);
    expect(res.status).toBe(400);
  });
});

describe("changing a role (super admins only)", () => {
  const applicant = {
    id: "u2",
    role: "user" as Role,
    firstName: "Priya",
    lastName: "Sharma",
    email: "p@example.com",
    suspendedAt: null as Date | null,
    emailVerifiedAt: new Date("2026-11-01") as Date | null,
    deletionRequestedAt: null as Date | null,
  };
  const setRole = (id: string, body: object) =>
    request(app)
      .post(`/api/admin/accounts/${id}/role`)
      .set("Cookie", cookie)
      .send(body);

  beforeEach(() => {
    vi.mocked(accountSummary).mockResolvedValue(applicant);
  });

  it("is refused to admins and applicants", async () => {
    for (const role of ["admin", "user"] as const) {
      signedInAs(role);
      expect((await setRole("u2", { role: "admin" })).status).toBe(403);
    }
    expect(changeRole).not.toHaveBeenCalled();
  });

  it("makes an applicant an admin and logs it", async () => {
    signedInAs("super_admin", "boss");
    expect((await setRole("u2", { role: "admin" })).status).toBe(204);
    expect(changeRole).toHaveBeenCalledWith("u2", "admin");
    expect(vi.mocked(recordActivity).mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({
        action: "role_changed",
        target: { id: "u2", name: "Priya Sharma", email: "p@example.com" },
        detail: "from User to Admin",
      }),
    );
  });

  it("moves an account between every role and logs each change", async () => {
    signedInAs("super_admin", "boss");
    const steps: [Role, Role, string][] = [
      ["user", "doctor_instructor", "from User to Doctor instructor"],
      [
        "doctor_instructor",
        "general_instructor",
        "from Doctor instructor to General instructor",
      ],
      ["general_instructor", "admin", "from General instructor to Admin"],
      ["admin", "doctor_instructor", "from Admin to Doctor instructor"],
      ["admin", "user", "from Admin to User"],
      ["general_instructor", "user", "from General instructor to User"],
    ];
    for (const [from, to, detail] of steps) {
      vi.mocked(accountSummary).mockResolvedValue({ ...applicant, role: from });
      expect((await setRole("u2", { role: to })).status).toBe(204);
      expect(changeRole).toHaveBeenLastCalledWith("u2", to);
      expect(vi.mocked(recordActivity).mock.calls.at(-1)?.[0]).toEqual(
        expect.objectContaining({ action: "role_changed", detail }),
      );
    }
  });

  it("explains why a change can't be made", async () => {
    signedInAs("super_admin", "boss");
    const cases: [Partial<typeof applicant>, string, string][] = [
      [{}, "user", "already has the User role"],
      [{ role: "admin" }, "admin", "already has the Admin role"],
      [
        { role: "doctor_instructor" },
        "doctor_instructor",
        "already has the Doctor instructor role",
      ],
      [{ suspendedAt: new Date() }, "admin", "Reactivate"],
      [{ deletionRequestedAt: new Date() }, "admin", "closed"],
      [{ emailVerifiedAt: null }, "admin", "confirmed their email"],
    ];
    for (const [change, role, text] of cases) {
      vi.mocked(accountSummary).mockResolvedValue({ ...applicant, ...change });
      const res = await setRole("u2", { role });
      expect(res.status).toBe(409);
      expect(res.body.error).toContain(text);
    }
    expect(changeRole).not.toHaveBeenCalled();
  });

  it("never changes yourself or a super admin, and checks the body", async () => {
    signedInAs("super_admin", "boss");
    expect((await setRole("boss", { role: "admin" })).status).toBe(403);
    vi.mocked(accountSummary).mockResolvedValue({
      ...applicant,
      role: "super_admin",
    });
    expect((await setRole("s2", { role: "user" })).status).toBe(403);
    vi.mocked(accountSummary).mockResolvedValue(applicant);
    for (const body of [{}, { role: "super_admin" }, { role: "admin", x: 1 }]) {
      expect((await setRole("u2", body)).status).toBe(400);
    }
    vi.mocked(accountSummary).mockResolvedValue(null);
    expect((await setRole("x", { role: "admin" })).status).toBe(404);
    expect(changeRole).not.toHaveBeenCalled();
  });
});
