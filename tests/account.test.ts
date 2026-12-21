import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

// --- Mock database: only the calls the account routes make ---
const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
  session: { findUnique: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
  savedSchool: { findMany: vi.fn(), deleteMany: vi.fn() },
  appliedSchool: { findMany: vi.fn(), deleteMany: vi.fn() },
  interviewPrepProgress: { findMany: vi.fn(), deleteMany: vi.fn() },
  auditLog: { findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
  purchase: { findMany: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("../src/db", () => ({ getPrisma: () => db }));

import { createApp } from "../src/app";
import { hashPassword } from "../src/auth/password";
import { SESSION_COOKIE } from "../src/auth/session";
import { TERMS_VERSION } from "../src/legal/terms";

const app = createApp();
const cookie = `${SESSION_COOKIE}=abc`;

const applicant = {
  id: "u1",
  firstName: "Priya",
  lastName: "Sharma",
  email: "priya@example.com",
  role: "user",
  termsVersion: TERMS_VERSION as string | null,
  emailVerifiedAt: new Date("2026-12-01T00:00:00Z") as Date | null,
};

function signedInAs(row: typeof applicant) {
  db.session.findUnique.mockResolvedValue({
    expiresAt: new Date(Date.now() + 60_000),
    user: row,
  });
}

const logged = () =>
  db.auditLog.create.mock.calls.map(([arg]) => arg.data as { action: string });

beforeEach(() => {
  vi.clearAllMocks();
  signedInAs(applicant);
  db.$transaction.mockResolvedValue([]);
});

describe("GET /api/account/export", () => {
  it("needs a signed-in user", async () => {
    db.session.findUnique.mockResolvedValue(null);
    const res = await request(app).get("/api/account/export");
    expect(res.status).toBe(401);
  });

  it("downloads everything stored about the user, without secrets", async () => {
    db.user.findUnique.mockResolvedValue({
      ...applicant,
      phone: "+1 555 010 2030",
      termsAcceptedAt: new Date("2026-12-01T10:00:00Z"),
      termsVersion: TERMS_VERSION,
    });
    db.savedSchool.findMany.mockResolvedValue([
      { createdAt: new Date(), school: { name: "Tufts" } },
    ]);
    db.appliedSchool.findMany.mockResolvedValue([
      { submitted: true, decision: null, school: { name: "Tufts" } },
    ]);
    db.interviewPrepProgress.findMany.mockResolvedValue([
      { questionType: "behavioural", createdAt: new Date() },
    ]);
    db.purchase.findMany.mockResolvedValue([
      {
        item: "pro",
        priceCents: 149900,
        startsAt: new Date("2026-12-21T10:00:00Z"),
        expiresAt: new Date("2027-12-21T10:00:00Z"),
        endedAt: null,
        createdAt: new Date("2026-12-21T10:00:00Z"),
      },
    ]);
    db.session.findMany.mockResolvedValue([
      { createdAt: new Date(), expiresAt: new Date() },
    ]);
    db.auditLog.findMany.mockResolvedValue([
      {
        action: "user_login",
        actorId: "u1",
        ip: "1.2.3.4",
        createdAt: new Date(),
      },
      {
        action: "user_viewed",
        actorId: "a1",
        ip: "5.6.7.8",
        createdAt: new Date(),
      },
    ]);

    const res = await request(app)
      .get("/api/account/export")
      .set("Cookie", cookie);

    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toMatch(
      /attachment; filename="?dentivara-my-data-\d{4}-\d{2}-\d{2}\.json"?/,
    );
    expect(res.headers["cache-control"]).toBe("no-store");
    const data = JSON.parse(res.text);
    expect(data.account).toMatchObject({
      email: "priya@example.com",
      phone: "+1 555 010 2030",
      // Which version of the terms they agreed to, and when.
      termsVersion: TERMS_VERSION,
      termsAcceptedAt: "2026-12-01T10:00:00.000Z",
    });
    expect(data.savedSchools).toEqual([
      expect.objectContaining({ school: "Tufts" }),
    ]);
    expect(data.purchases).toEqual([
      expect.objectContaining({ item: "Pro", price: "$1499.00" }),
    ]);
    expect(data.applications).toEqual([
      { school: "Tufts", submitted: true, decision: null },
    ]);
    expect(data.interviewPrep[0].item).toBe("behavioural");
    // Staff actions on the account are listed without naming the staff member.
    expect(data.activity.map((a: { by: string }) => a.by)).toEqual([
      "you",
      "DentiVara staff",
    ]);
    // Only the user's own rows are read; the password hash is left out.
    expect(db.user.findUnique).toHaveBeenCalledWith({
      where: { id: "u1" },
      omit: { passwordHash: true },
    });
    expect(db.savedSchool.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "u1" } }),
    );
    expect(logged()).toEqual([
      expect.objectContaining({ action: "data_exported", actorId: "u1" }),
    ]);
  });

  it("uses one database connection at a time, so many downloads at once don't use them all", async () => {
    db.user.findUnique.mockResolvedValue(applicant);
    let running = 0;
    let most = 0;
    for (const table of [
      db.savedSchool,
      db.appliedSchool,
      db.interviewPrepProgress,
      db.session,
      db.auditLog,
      db.purchase,
    ]) {
      table.findMany.mockImplementation(async () => {
        most = Math.max(most, ++running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        return [];
      });
    }
    const res = await request(app)
      .get("/api/account/export")
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(most).toBe(1);
  });
});

describe("DELETE /api/account", () => {
  it("closes the account and signs them out; it is deleted for good 30 days later", async () => {
    vi.useFakeTimers({
      now: new Date("2026-12-08T10:00:00Z"),
      toFake: ["Date"],
    });
    db.user.findUnique.mockResolvedValue({
      passwordHash: await hashPassword("dental2026"),
    });

    const res = await request(app)
      .delete("/api/account")
      .set("Cookie", cookie)
      .send({ password: "dental2026" });
    vi.useRealTimers();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleteOn: "2027-01-07T10:00:00.000Z" });
    // Closed and signed out everywhere, in one transaction...
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.$transaction.mock.calls[0][0]).toHaveLength(2);
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { deletionRequestedAt: new Date("2026-12-08T10:00:00Z") },
    });
    expect(db.session.deleteMany).toHaveBeenCalledWith({
      where: { userId: "u1" },
    });
    // ...but nothing is deleted yet, so signing in again can restore it.
    expect(db.user.delete).not.toHaveBeenCalled();
    expect(db.savedSchool.deleteMany).not.toHaveBeenCalled();
    expect(db.auditLog.updateMany).not.toHaveBeenCalled();
    expect(logged()).toEqual([
      expect.objectContaining({ action: "account_closed", actorId: "u1" }),
    ]);
    // Signed out: the cookie is cleared.
    const cookies = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
    expect(cookies.some((c) => c.startsWith(`${SESSION_COOKIE}=;`))).toBe(true);
  });

  it("a closed account's session no longer works", async () => {
    signedInAs({
      ...applicant,
      deletionRequestedAt: new Date(),
    } as typeof applicant);
    const res = await request(app).get("/api/auth/me").set("Cookie", cookie);
    expect(res.status).toBe(401);
  });

  it("keeps the account when the password is wrong or missing", async () => {
    db.user.findUnique.mockResolvedValue({
      passwordHash: await hashPassword("dental2026"),
    });

    const wrong = await request(app)
      .delete("/api/account")
      .set("Cookie", cookie)
      .send({ password: "guess2026" });
    expect(wrong.status).toBe(400);
    expect(wrong.body.errors.password).toEqual(["Your password is wrong."]);

    const missing = await request(app)
      .delete("/api/account")
      .set("Cookie", cookie)
      .send({});
    expect(missing.status).toBe(400);
    expect(missing.body.errors.password).toEqual(["Enter your password."]);

    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("doesn't let admin accounts delete themselves", async () => {
    signedInAs({ ...applicant, role: "admin" });
    const res = await request(app)
      .delete("/api/account")
      .set("Cookie", cookie)
      .send({ password: "dental2026" });
    expect(res.status).toBe(403);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("needs a signed-in user", async () => {
    db.session.findUnique.mockResolvedValue(null);
    const res = await request(app)
      .delete("/api/account")
      .send({ password: "x" });
    expect(res.status).toBe(401);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe("terms version", () => {
  const me = () => request(app).get("/api/auth/me").set("Cookie", cookie);

  it("an applicant on the current version is up to date", async () => {
    const res = await me();
    expect(res.body.user.termsUpToDate).toBe(true);
  });

  it("an applicant on an older version, or none, must agree again", async () => {
    signedInAs({ ...applicant, termsVersion: "2020-01-01" });
    expect((await me()).body.user.termsUpToDate).toBe(false);
    signedInAs({ ...applicant, termsVersion: null });
    expect((await me()).body.user.termsUpToDate).toBe(false);
  });

  it("staff accounts are never asked", async () => {
    signedInAs({ ...applicant, role: "admin", termsVersion: null });
    expect((await me()).body.user.termsUpToDate).toBe(true);
  });
});

describe("POST /api/account/terms", () => {
  const accept = (body: object) =>
    request(app).post("/api/account/terms").set("Cookie", cookie).send(body);

  it("needs a signed-in user", async () => {
    db.session.findUnique.mockResolvedValue(null);
    const res = await request(app)
      .post("/api/account/terms")
      .send({ accept: true });
    expect(res.status).toBe(401);
  });

  it("refuses without an explicit agreement", async () => {
    signedInAs({ ...applicant, termsVersion: null });
    for (const body of [{}, { accept: false }, { accept: "yes" }]) {
      const res = await accept(body);
      expect(res.status).toBe(400);
      expect(res.body.errors.accept[0]).toMatch(/agree to the updated Terms/);
    }
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("saves the current version and time, and logs it", async () => {
    signedInAs({ ...applicant, termsVersion: "2020-01-01" });
    const res = await accept({ accept: true });
    expect(res.status).toBe(200);
    expect(res.body.user.termsUpToDate).toBe(true);
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { termsAcceptedAt: expect.any(Date), termsVersion: TERMS_VERSION },
    });
    expect(logged().map((e) => e.action)).toEqual(["terms_accepted"]);
  });
});
