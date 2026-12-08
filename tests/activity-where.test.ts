import { describe, expect, it } from "vitest";
import { activityWhere } from "../src/audit/log";

describe("activityWhere", () => {
  it("shows everything by or about one account", () => {
    expect(activityWhere({ userId: "u1" })).toEqual({
      AND: [{ OR: [{ actorId: "u1" }, { targetId: "u1" }] }],
    });
  });

  it("splits staff from applicants, failed sign-ins by the page they came from", () => {
    expect(activityWhere({ who: "staff" })).toEqual({
      AND: [
        {
          OR: [
            { actorRole: { in: ["admin", "super_admin"] } },
            { action: { in: ["admin_login_failed", "admin_login_locked"] } },
          ],
        },
      ],
    });
    expect(activityWhere({ who: "applicants" })).toEqual({
      AND: [{ OR: [{ actorRole: "user" }, { action: "user_login_failed" }] }],
    });
  });

  it("combines the filters", () => {
    const where = activityWhere({
      actions: ["user_login"],
      who: "applicants",
      userId: "u1",
      from: "2026-11-01",
    });
    expect(where.action).toEqual({ in: ["user_login"] });
    expect(where.AND).toHaveLength(2);
    expect(where.createdAt).toEqual({
      gte: new Date("2026-11-01T00:00:00.000Z"),
    });
  });

  it("has no conditions without filters", () => {
    expect(activityWhere({})).toEqual({});
  });
});
