import { describe, expect, it } from "vitest";
import {
  ADMIN_PAGE_SIZE,
  pageOfUsers,
  userListQuery,
  phoneDigits,
  userWhere,
} from "../src/admin/list-options";

const day = (n: number) => new Date(Date.UTC(2026, 10, n));

function user(
  name: string,
  percent: number,
  joined: number,
  lastLogin: number | null,
) {
  const [firstName, lastName] = name.split(" ");
  return {
    createdAt: day(joined),
    lastLoginAt: lastLogin === null ? null : day(lastLogin),
    profile: {
      firstName,
      lastName,
      email: `${firstName.toLowerCase()}@example.com`,
    },
    readiness: { percent },
  };
}

const users = [
  user("Asha Rao", 80, 10, 28),
  user("Ben Cole", 20, 20, null),
  user("Chen Li", 50, 15, 29),
  user("Dev Patel", 35, 25, 20),
];
const names = (list: typeof users) => list.map((u) => u.profile.firstName);

describe("sorting the admin user list", () => {
  it.each([
    ["newest", ["Dev", "Ben", "Chen", "Asha"]],
    ["oldest", ["Asha", "Chen", "Ben", "Dev"]],
    ["name", ["Asha", "Ben", "Chen", "Dev"]],
    ["readiness_high", ["Asha", "Chen", "Dev", "Ben"]],
    ["readiness_low", ["Ben", "Dev", "Chen", "Asha"]],
    // Never signed in goes last.
    ["last_active", ["Chen", "Asha", "Dev", "Ben"]],
  ] as const)("%s", (sort, expected) => {
    expect(names(pageOfUsers(users, { sort }).users)).toEqual(expected);
  });

  it("is newest first by default", () => {
    expect(names(pageOfUsers(users, {}).users)).toEqual([
      "Dev",
      "Ben",
      "Chen",
      "Asha",
    ]);
  });
});

describe("filtering by readiness", () => {
  it.each([
    ["0-24", ["Ben"]],
    ["25-49", ["Dev"]],
    ["50-74", ["Chen"]],
    ["75-100", ["Asha"]],
  ] as const)("%s%%", (readiness, expected) => {
    const result = pageOfUsers(users, { readiness });
    expect(names(result.users)).toEqual(expected);
    expect(result.total).toBe(expected.length);
  });
});

describe("pages", () => {
  it(`shows ${ADMIN_PAGE_SIZE} per page and counts them all`, () => {
    const many = Array.from({ length: 45 }, (_, i) =>
      user(`User${i} X`, i, 1 + (i % 28), null),
    );
    const page3 = pageOfUsers(many, { page: 3, sort: "readiness_low" });
    expect(page3.total).toBe(45);
    expect(page3.users).toHaveLength(5);
    expect(page3.users[0].readiness.percent).toBe(40);
  });
});

describe("database filters", () => {
  const now = day(30);

  it("lists applicants and instructors, never staff", () => {
    expect(userWhere({}, now)).toEqual({
      role: { in: ["user", "doctor_instructor", "general_instructor"] },
    });
    expect(userWhere({ role: "doctor_instructor" }, now)).toEqual({
      role: "doctor_instructor",
    });
    expect(userListQuery.safeParse({ role: "admin" }).success).toBe(false);
    expect(userListQuery.safeParse({ role: "super_admin" }).success).toBe(
      false,
    );
  });

  it("combines search, state, exams, applying and joined date", () => {
    expect(
      userWhere(
        {
          q: " priya ",
          state: "California",
          inbde: "done",
          toefl: "preparing",
          applying: "yes",
          joined: "7",
        },
        now,
      ),
    ).toEqual({
      role: { in: ["user", "doctor_instructor", "general_instructor"] },
      OR: [
        { firstName: { contains: "priya", mode: "insensitive" } },
        { lastName: { contains: "priya", mode: "insensitive" } },
        { email: { contains: "priya", mode: "insensitive" } },
      ],
      state: "California",
      inbdeStatus: "done",
      toeflStatus: "preparing",
      appliedSchools: { some: {} },
      createdAt: { gte: day(23) },
    });
    expect(userWhere({ applying: "no" }, now)).toEqual({
      role: { in: ["user", "doctor_instructor", "general_instructor"] },
      appliedSchools: { none: {} },
    });
  });

  it("finds a person by phone, typed with or without +, spaces or the country code", () => {
    const byPhone = (digits: string) => ({
      role: { in: ["user", "doctor_instructor", "general_instructor"] },
      OR: [
        { firstName: { contains: digits, mode: "insensitive" } },
        { lastName: { contains: digits, mode: "insensitive" } },
        { email: { contains: digits, mode: "insensitive" } },
        { phoneKey: { contains: digits } },
      ],
    });
    expect(userWhere({ q: "+1 201 555 0125" }, now)).toEqual(
      byPhone("12015550125"),
    );
    expect(userWhere({ q: "12015550125" }, now)).toEqual(
      byPhone("12015550125"),
    );
    expect(userWhere({ q: "(201) 555-0125" }, now)).toEqual(
      byPhone("2015550125"),
    );
    // Not a phone: words, or too few digits.
    expect(phoneDigits("test_dv_042")).toBeNull();
    expect(phoneDigits("042")).toBeNull();
    expect(phoneDigits("Priya 9876")).toBeNull();
  });

  it("finds a person by full name: every word must match a name or the email", () => {
    const word = (w: string) => ({
      OR: [
        { firstName: { contains: w, mode: "insensitive" } },
        { lastName: { contains: w, mode: "insensitive" } },
        { email: { contains: w, mode: "insensitive" } },
      ],
    });
    expect(userWhere({ q: "  Test   User 031 " }, now)).toEqual({
      role: { in: ["user", "doctor_instructor", "general_instructor"] },
      AND: [word("Test"), word("User"), word("031")],
    });
    expect(userWhere({ q: "   " }, now)).toEqual({
      role: { in: ["user", "doctor_instructor", "general_instructor"] },
    });
  });

  it("accepts only known filter values", () => {
    expect(
      userListQuery.safeParse({ readiness: "50-74", sort: "name" }).success,
    ).toBe(true);
    for (const bad of [
      { readiness: "10-20" },
      { inbde: "passed" },
      { applying: "maybe" },
      { joined: "365" },
      { sort: "email" },
      { page: "0" },
    ]) {
      expect(userListQuery.safeParse(bad).success).toBe(false);
    }
  });
});

describe("filtering by plan", () => {
  const now = day(30);
  const people = {
    role: { in: ["user", "doctor_instructor", "general_instructor"] },
  };

  it("Free includes plans that have run out", () => {
    expect(userWhere({ plan: "free" }, now)).toEqual({
      ...people,
      AND: [
        {
          OR: [
            { plan: "free" },
            { planExpiresAt: null },
            { planExpiresAt: { lte: now } },
          ],
        },
      ],
    });
  });

  it("a paid plan, or any paid plan, only while it is running", () => {
    expect(userWhere({ plan: "pro" }, now)).toEqual({
      ...people,
      AND: [{ plan: "pro", planExpiresAt: { gt: now } }],
    });
    expect(userWhere({ plan: "paid" }, now)).toEqual({
      ...people,
      AND: [{ plan: { not: "free" }, planExpiresAt: { gt: now } }],
    });
  });

  it("keeps the search working alongside it", () => {
    const where = userWhere({ plan: "premium", q: "asha" }, now);
    expect(where.OR).toHaveLength(3);
    expect(where.AND).toEqual([
      { plan: "premium", planExpiresAt: { gt: now } },
    ]);
    expect(userListQuery.safeParse({ plan: "gold" }).success).toBe(false);
  });
});
