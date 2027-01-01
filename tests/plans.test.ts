import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A small in-memory stand-in for the database tables the plan code reads.
const db = vi.hoisted(() => ({
  dentalSchool: { findMany: vi.fn(), findUnique: vi.fn() },
  savedSchool: { count: vi.fn(), createMany: vi.fn(), findMany: vi.fn() },
  appliedSchool: { count: vi.fn(), createMany: vi.fn(), findMany: vi.fn() },
  // Free adds run in a transaction under a per-user lock (src/plans/free-list.ts).
  $transaction: vi.fn(),
  $executeRaw: vi.fn(),
  user: { findUnique: vi.fn(), update: vi.fn() },
  purchase: {
    create: vi.fn(),
    findMany: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
  },
  // Plans set to renew automatically (none unless a test says so).
  subscription: { findMany: vi.fn(), findFirst: vi.fn() },
}));
vi.mock("../src/db", () => ({ getPrisma: () => db }));

vi.mock("../src/auth/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/auth/session")>()),
  getSessionUser: vi.fn(),
}));
vi.mock("../src/audit/log", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/audit/log")>()),
  recordActivity: vi.fn(async () => {}),
}));
vi.mock("../src/audit/details", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/audit/details")>()),
  schoolName: vi.fn(async (slug: string) => `School ${slug}`),
}));
vi.mock("../src/interview/queries", () => ({
  getInterviewReadiness: vi.fn(),
  setBenchCourse: vi.fn().mockResolvedValue({}),
  setQuestionTypeReady: vi.fn().mockResolvedValue({}),
}));
vi.mock("../src/profile/queries", () => ({
  getProfile: vi.fn(),
  phoneTaken: vi.fn().mockResolvedValue(false),
  updateProfile: vi.fn().mockResolvedValue({ profile: {}, readiness: {} }),
}));
vi.mock("../src/admin/queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/admin/queries")>()),
  accountSummary: vi.fn(),
}));

import { createApp } from "../src/app";
import { accountSummary } from "../src/admin/queries";
import { recordActivity } from "../src/audit/log";
import { getSessionUser, SESSION_COOKIE } from "../src/auth/session";
import { setQuestionTypeReady } from "../src/interview/queries";
import { effectivePlan, maskSchool } from "../src/plans/access";
import { addMonths, planEnd } from "../src/plans/catalog";
import { updateProfile } from "../src/profile/queries";

const app = createApp();
const cookie = `${SESSION_COOKIE}=token`;

/** The 5 schools Free sees in full, and one it doesn't. */
const OPEN = ["a-school", "b-school", "c-school", "d-school", "e-school"];
const LOCKED = "z-school";

function card(slug: string) {
  return {
    slug,
    name: `Name ${slug}`,
    university: "Uni",
    city: "City",
    state: "State",
    programType: "DDS",
    programDuration: "2 years",
    tuitionFees: "$100",
    internationalDentistProgram: "Yes",
    programName: "IDP",
    acceptsInternational: "Yes",
    deadlineDate: "2027-05-01",
    classStart: "January 2028",
    abbreviations: "",
  };
}

function signedIn(plan: "free" | "pro", role = "user") {
  vi.mocked(getSessionUser).mockResolvedValue({
    termsUpToDate: true,
    emailVerified: true,
    plan,
    id: "u1",
    name: "Asha Rao",
    email: "asha@example.com",
    role: role as "user",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  signedIn("free");
  // take: 5 is the Free list (first five by name); anything else is the school list.
  db.dentalSchool.findMany.mockImplementation(
    async (args: { take?: number }) =>
      args?.take ? OPEN.map((slug) => ({ slug })) : [...OPEN, LOCKED].map(card),
  );
  db.dentalSchool.findUnique.mockImplementation(
    async ({ where }: { where: { slug: string } }) => ({
      ...card(where.slug),
      id: `id-${where.slug}`,
    }),
  );
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) =>
    fn(db),
  );
  db.savedSchool.count.mockResolvedValue(0);
  db.savedSchool.createMany.mockResolvedValue({ count: 1 });
  db.appliedSchool.count.mockResolvedValue(0);
  db.appliedSchool.createMany.mockResolvedValue({ count: 1 });
  db.savedSchool.findMany.mockResolvedValue([]);
  db.appliedSchool.findMany.mockResolvedValue([]);
  db.subscription.findMany.mockResolvedValue([]);
  db.subscription.findFirst.mockResolvedValue(null);
});

describe("plan dates", () => {
  it("adds calendar months, keeping to the last day of a short month", () => {
    expect(addMonths(new Date("2026-12-21T10:00:00Z"), 12).toISOString()).toBe(
      "2027-12-21T10:00:00.000Z",
    );
    expect(addMonths(new Date("2027-01-31T00:00:00Z"), 1).toISOString()).toBe(
      "2027-02-28T00:00:00.000Z",
    );
  });

  it("ends a month on the day before the same date next month, at the end of that day", () => {
    const start = new Date("2026-12-25T10:30:00Z");
    expect(planEnd(start, 1).toISOString()).toBe("2027-01-24T23:59:59.999Z");
    expect(planEnd(start, 12).toISOString()).toBe("2027-12-24T23:59:59.999Z");
    // A start on the 31st: February has no 31st, so the month ends on Feb 27.
    expect(planEnd(new Date("2027-01-31T08:00:00Z"), 1).toISOString()).toBe(
      "2027-02-27T23:59:59.999Z",
    );
  });

  it("counts a plan past its end as Free", () => {
    const now = new Date("2027-06-01T00:00:00Z");
    expect(effectivePlan("pro", new Date("2027-07-01T00:00:00Z"), now)).toBe(
      "pro",
    );
    expect(effectivePlan("pro", new Date("2027-05-01T00:00:00Z"), now)).toBe(
      "free",
    );
    expect(effectivePlan("pro", null, now)).toBe("free");
  });

  it("hides a locked school's paid fields but keeps its name and place", () => {
    const masked = maskSchool(card(LOCKED), new Set(OPEN));
    expect(masked).toMatchObject({
      name: `Name ${LOCKED}`,
      city: "City",
      tuitionFees: "",
      deadlineDate: "",
      locked: true,
    });
    expect(maskSchool(card("a-school"), new Set(OPEN))).not.toHaveProperty(
      "locked",
    );
  });
});

describe("Free plan limits", () => {
  it("lists every school, with details only for the 5 open ones", async () => {
    const res = await request(app).get("/api/schools").set("Cookie", cookie);
    expect(res.status).toBe(200);
    const locked = res.body.schools.filter(
      (s: { locked?: boolean }) => s.locked,
    );
    expect(locked.map((s: { slug: string }) => s.slug)).toEqual([LOCKED]);
    expect(locked[0].tuitionFees).toBe("");
  });

  it("shows paid plans every school in full", async () => {
    signedIn("pro");
    const res = await request(app).get("/api/schools").set("Cookie", cookie);
    expect(res.body.schools.some((s: { locked?: boolean }) => s.locked)).toBe(
      false,
    );
  });

  it("opens an open school, and answers 402 with only the name for a locked one", async () => {
    const open = await request(app)
      .get("/api/schools/a-school")
      .set("Cookie", cookie);
    expect(open.status).toBe(200);

    const locked = await request(app)
      .get(`/api/schools/${LOCKED}`)
      .set("Cookie", cookie);
    expect(locked.status).toBe(402);
    expect(locked.body.code).toBe("upgrade_required");
    expect(locked.body.school).toEqual({
      slug: LOCKED,
      name: `Name ${LOCKED}`,
      university: "Uni",
      city: "City",
      state: "State",
      programType: "DDS",
    });
  });

  it("saves up to 2 open schools", async () => {
    // The schools already on the user's list (read under the lock).
    const held = (...slugs: string[]) =>
      slugs.map((slug) => ({ schoolId: `id-${slug}` }));
    db.savedSchool.findMany.mockResolvedValueOnce(held("x-school"));
    const second = await request(app)
      .put("/api/saved/a-school")
      .set("Cookie", cookie);
    expect(second.status).toBe(204);
    // Counted and added under the user's lock, so simultaneous saves can't pass the limit.
    expect(db.$executeRaw).toHaveBeenCalled();

    db.savedSchool.findMany.mockResolvedValueOnce(held("x-school", "a-school"));
    const third = await request(app)
      .put("/api/saved/b-school")
      .set("Cookie", cookie);
    expect(third.status).toBe(402);
    expect(third.body.error).toMatch(/up to 2 schools/);

    // Saving one that is already saved again is harmless.
    db.savedSchool.findMany.mockResolvedValueOnce(held("x-school", "a-school"));
    const again = await request(app)
      .put("/api/saved/a-school")
      .set("Cookie", cookie);
    expect(again.status).toBe(204);
  });

  it("can't save or track a locked school", async () => {
    const saved = await request(app)
      .put(`/api/saved/${LOCKED}`)
      .set("Cookie", cookie);
    const tracked = await request(app)
      .put(`/api/applications/${LOCKED}`)
      .set("Cookie", cookie);
    expect([saved.status, tracked.status]).toEqual([402, 402]);
  });

  it("tracks up to 2 schools in Apply & Track", async () => {
    db.appliedSchool.findMany.mockResolvedValueOnce([
      { schoolId: "id-a-school" },
      { schoolId: "id-b-school" },
    ]);
    const res = await request(app)
      .put("/api/applications/c-school")
      .set("Cookie", cookie);
    expect(res.status).toBe(402);
    expect(res.body.error).toMatch(/track up to 2 schools/);
  });

  it("ticks only the sample interview and bench items", async () => {
    const sample = await request(app)
      .put("/api/interview-prep/personal")
      .set("Cookie", cookie)
      .send({ ready: true });
    const bench = await request(app)
      .put("/api/interview-prep/bench-class2-prep")
      .set("Cookie", cookie)
      .send({ ready: true });
    const paid = await request(app)
      .put("/api/interview-prep/clinical")
      .set("Cookie", cookie)
      .send({ ready: true });
    const course = await request(app)
      .put("/api/interview-prep/bench-course")
      .set("Cookie", cookie)
      .send({ status: "done" });
    expect([sample.status, bench.status, paid.status, course.status]).toEqual([
      200, 200, 402, 402,
    ]);
    expect(setQuestionTypeReady).toHaveBeenCalledTimes(2);
  });

  it("keeps TOEFL, credential evaluation and documents for paid plans", async () => {
    const board = await request(app)
      .patch("/api/profile")
      .set("Cookie", cookie)
      .send({ nbdePassed: true });
    const toefl = await request(app)
      .patch("/api/profile")
      .set("Cookie", cookie)
      .send({ toeflStatus: "done" });
    expect([board.status, toefl.status]).toEqual([200, 402]);
    expect(updateProfile).toHaveBeenCalledTimes(1);

    signedIn("pro");
    const paid = await request(app)
      .patch("/api/profile")
      .set("Cookie", cookie)
      .send({ toeflStatus: "done" });
    expect(paid.status).toBe(200);
  });

  it("lets Free clear TOEFL and other paid fields entered while paid, but not set them", async () => {
    const send = (body: object) =>
      request(app).patch("/api/profile").set("Cookie", cookie).send(body);
    const cleared = await send({
      toeflStatus: "not_started",
      toeflIbtScore: null,
      lettersCount: 0,
      caapidToefl: false,
    });
    const emptied = await send({ toeflIbtScore: "" });
    const lowered = await send({ toeflStatus: "preparing" });
    const mixed = await send({ toeflStatus: "not_started", toeflIbtScore: 90 });
    expect([
      cleared.status,
      emptied.status,
      lowered.status,
      mixed.status,
    ]).toEqual([200, 200, 402, 402]);
    expect(updateProfile).toHaveBeenCalledTimes(2);
  });

  it("has no limits for staff", async () => {
    signedIn("free", "admin");
    const res = await request(app)
      .get(`/api/schools/${LOCKED}`)
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
  });
});

describe("GET /api/plan", () => {
  it("shows the plan, its dates and the purchase history", async () => {
    const start = new Date(Date.now() - 86_400_000);
    const end = addMonths(start, 12);
    db.user.findUnique.mockResolvedValue({ plan: "pro", planExpiresAt: end });
    db.purchase.findMany.mockResolvedValue([
      {
        id: "p2",
        item: "mock_interview",
        priceCents: 200_00,
        startsAt: start,
        expiresAt: null,
        endedAt: null,
        source: "admin",
        createdAt: start,
      },
      {
        id: "p1",
        item: "pro",
        priceCents: 1499_00,
        startsAt: start,
        expiresAt: end,
        endedAt: null,
        source: "admin",
        createdAt: start,
      },
    ]);
    const res = await request(app).get("/api/plan").set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      plan: "pro",
      startedAt: start.toISOString(),
      expiresAt: end.toISOString(),
      renewal: {
        renews: false,
        paymentFailed: false,
        nextStartsOn: new Date(end.getTime() + 1).toISOString(),
        priceCents: 1499_00,
      },
    });
    expect(
      res.body.purchases.map((p: { name: string; status: string }) => [
        p.name,
        p.status,
      ]),
    ).toEqual([
      ["Mock interview and review (90 min)", "bought"],
      ["Pro", "active"],
    ]);
  });

  it("needs a signed-in user", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(null);
    const res = await request(app).get("/api/plan");
    expect(res.status).toBe(401);
  });
});

describe("plans set to renew", () => {
  it("stay open for 3 days past their end while Stripe takes the payment", async () => {
    const end = new Date(Date.now() - 2 * 86_400_000);
    const start = new Date(end.getTime() - 30 * 86_400_000);
    // The account's plan was set with the 3 extra days.
    db.user.findUnique.mockResolvedValue({
      plan: "monthly",
      planExpiresAt: new Date(end.getTime() + 3 * 86_400_000),
    });
    db.purchase.findMany.mockResolvedValue([
      {
        id: "p1",
        item: "monthly",
        priceCents: 20_00,
        startsAt: start,
        expiresAt: end,
        endedAt: null,
        source: "stripe",
        createdAt: start,
      },
    ]);
    db.subscription.findMany.mockResolvedValue([{ plan: "monthly" }]);
    db.subscription.findFirst.mockResolvedValue({
      plan: "monthly",
      renews: true,
      status: "past_due",
    });
    const res = await request(app).get("/api/plan").set("Cookie", cookie);
    expect(res.body).toMatchObject({
      plan: "monthly",
      // Its own last day is shown, not the extra days.
      expiresAt: end.toISOString(),
      renewal: { renews: true, paymentFailed: true, priceCents: 20_00 },
    });
    expect(res.body.purchases[0].status).toBe("active");
  });
});

describe("super admin plan controls", () => {
  const applicant = {
    id: "u2",
    role: "user" as const,
    firstName: "Ravi",
    lastName: "Kumar",
    email: "ravi@example.com",
    suspendedAt: null,
    emailVerifiedAt: new Date(),
    deletionRequestedAt: null,
  };

  beforeEach(() => {
    signedIn("free", "super_admin");
    vi.mocked(accountSummary).mockResolvedValue(applicant);
    db.purchase.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        id: "p1",
        endedAt: null,
        createdAt: new Date(),
        ...data,
      }),
    );
    db.purchase.findMany.mockResolvedValue([]);
    db.user.findUnique.mockResolvedValue({ plan: "free", planExpiresAt: null });
    db.user.update.mockResolvedValue({});
  });

  it("gives an applicant Pro for a year and logs it", async () => {
    const res = await request(app)
      .post("/api/admin/accounts/u2/purchases")
      .set("Cookie", cookie)
      .send({ item: "pro" });
    expect(res.status).toBe(200);
    const { data } = db.purchase.create.mock.calls[0][0];
    expect(data).toMatchObject({
      userId: "u2",
      item: "pro",
      priceCents: 1499_00,
    });
    // 12 months: to the end of the day before the same date next year.
    expect(data.expiresAt).toEqual(planEnd(data.startsAt as Date, 12));
    expect((data.expiresAt as Date).toISOString()).toMatch(/T23:59:59\.999Z$/);
    expect(recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({ action: "plan_granted", detail: "Pro" }),
    );
  });

  it("rejects an unknown item, and staff accounts", async () => {
    const bad = await request(app)
      .post("/api/admin/accounts/u2/purchases")
      .set("Cookie", cookie)
      .send({ item: "platinum" });
    expect(bad.status).toBe(400);

    vi.mocked(accountSummary).mockResolvedValue({
      ...applicant,
      role: "admin",
    });
    const staff = await request(app)
      .post("/api/admin/accounts/u2/purchases")
      .set("Cookie", cookie)
      .send({ item: "pro" });
    expect(staff.status).toBe(409);
  });

  it("is for super admins only", async () => {
    signedIn("free", "admin");
    const res = await request(app)
      .post("/api/admin/accounts/u2/purchases")
      .set("Cookie", cookie)
      .send({ item: "pro" });
    expect(res.status).toBe(403);
  });

  it("ends a running plan, but not one that isn't running", async () => {
    const start = new Date(Date.now() - 86_400_000);
    const running = {
      id: "p1",
      item: "yearly",
      priceCents: 200_00,
      startsAt: start,
      expiresAt: addMonths(start, 12),
      endedAt: null,
      source: "admin",
      createdAt: start,
    };
    db.purchase.findFirst.mockResolvedValueOnce(running);
    db.purchase.update.mockResolvedValue({ ...running, endedAt: new Date() });
    const ended = await request(app)
      .post("/api/admin/accounts/u2/purchases/p1/end")
      .set("Cookie", cookie);
    expect(ended.status).toBe(200);
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: "u2" },
      data: { plan: "free", planExpiresAt: null },
    });

    db.purchase.findFirst.mockResolvedValueOnce(null);
    const missing = await request(app)
      .post("/api/admin/accounts/u2/purchases/p9/end")
      .set("Cookie", cookie);
    expect(missing.status).toBe(404);
  });

  it("moves a plan's end date, and brings back one that ended", async () => {
    const start = new Date(Date.now() - 400 * 86_400_000);
    const ended = {
      id: "p1",
      item: "pro",
      priceCents: 1499_00,
      startsAt: start,
      expiresAt: addMonths(start, 12),
      endedAt: null,
      source: "admin",
      createdAt: start,
    };
    db.purchase.findFirst.mockResolvedValue(ended);
    const next = new Date(Date.now() + 60 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    db.purchase.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        ...ended,
        ...data,
      }),
    );
    db.purchase.findMany.mockImplementation(async () => [
      { ...ended, expiresAt: new Date(`${next}T23:59:59.999Z`) },
    ]);
    const res = await request(app)
      .post("/api/admin/accounts/u2/purchases/p1/end-date")
      .set("Cookie", cookie)
      .send({ endsOn: next });
    expect(res.status).toBe(200);
    expect(db.purchase.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { expiresAt: new Date(`${next}T23:59:59.999Z`), endedAt: null },
      }),
    );
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: "u2" },
      data: { plan: "pro", planExpiresAt: new Date(`${next}T23:59:59.999Z`) },
    });
    expect(recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "plan_changed",
        detail: `Pro: ends ${next}`,
      }),
    );
  });

  it("refuses a date that isn't after today, a bad date, a service or a missing plan", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const send = (id: string, endsOn: string) =>
      request(app)
        .post(`/api/admin/accounts/u2/purchases/${id}/end-date`)
        .set("Cookie", cookie)
        .send({ endsOn });
    expect((await send("p1", today)).status).toBe(400);
    expect((await send("p1", "2099-01-01")).status).toBe(400);
    expect((await send("p1", "soon")).status).toBe(400);

    const later = new Date(Date.now() + 30 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    db.purchase.findFirst.mockResolvedValueOnce({
      id: "s1",
      item: "mock_interview",
      priceCents: 200_00,
      startsAt: new Date(),
      expiresAt: null,
      endedAt: null,
      source: "admin",
      createdAt: new Date(),
    });
    expect((await send("s1", later)).status).toBe(404);
    db.purchase.findFirst.mockResolvedValueOnce(null);
    expect((await send("p9", later)).status).toBe(404);
    expect(db.purchase.update).not.toHaveBeenCalled();
  });

  it("lets only super admins change an end date", async () => {
    signedIn("free", "admin");
    const res = await request(app)
      .post("/api/admin/accounts/u2/purchases/p1/end-date")
      .set("Cookie", cookie)
      .send({ endsOn: "2027-06-01" });
    expect(res.status).toBe(403);
  });
});
