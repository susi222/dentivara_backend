import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.APP_URL = "https://app.example.com";
});

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  emailUnsubscribe: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
    count: vi.fn(),
    groupBy: vi.fn(),
  },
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
vi.mock("../src/email/send", () => ({ sendEmail: vi.fn(async () => {}) }));

import { createApp } from "../src/app";
import { recordActivity } from "../src/audit/log";
import { getSessionUser, SESSION_COOKIE } from "../src/auth/session";
import { sendEmail } from "../src/email/send";
import {
  emailToken,
  maskEmail,
  sendMarketingEmail,
  unsubscribeReport,
} from "../src/email/unsubscribe";

const app = createApp();
const cookie = `${SESSION_COOKIE}=token`;
const TOKEN = "tok_abcdefghijklmnopqrstuvwxyz";
const NOW = new Date("2027-01-10T10:00:00Z");

const owner = (extra = {}) => ({
  id: "u1",
  email: "asha@example.com",
  firstName: "Asha",
  lastName: "Rao",
  role: "user",
  marketingEmails: true,
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.mocked(getSessionUser).mockResolvedValue({
    termsUpToDate: true,
    emailVerified: true,
    plan: "free",
    id: "u1",
    name: "Asha Rao",
    email: "asha@example.com",
    role: "user",
  });
  db.user.updateMany.mockResolvedValue({ count: 1 });
  db.emailUnsubscribe.create.mockResolvedValue({ id: "un1" });
  db.emailUnsubscribe.updateMany.mockResolvedValue({ count: 1 });
});

describe("the tips emails", () => {
  it("end with an unsubscribe link and carry the one-click headers", async () => {
    db.user.findUnique
      .mockResolvedValueOnce({
        email: "asha@example.com",
        marketingEmails: true,
        deletionRequestedAt: null,
      })
      .mockResolvedValueOnce({ emailToken: TOKEN });
    const sent = await sendMarketingEmail("u1", {
      subject: "Interview tips",
      text: "Hello",
      html: "<p>Hello</p>",
    });
    expect(sent).toBe(true);
    const email = vi.mocked(sendEmail).mock.calls[0]![0];
    expect(email.text).toContain(
      `Unsubscribe: https://app.example.com/unsubscribe?t=${TOKEN}`,
    );
    expect(email.html).toContain(
      `href="https://app.example.com/unsubscribe?t=${TOKEN}"`,
    );
    expect(email.headers).toEqual({
      "List-Unsubscribe": `<https://app.example.com/api/emails/unsubscribe?t=${TOKEN}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });

  it("aren't sent to someone who turned them off", async () => {
    db.user.findUnique.mockResolvedValueOnce({
      email: "asha@example.com",
      marketingEmails: false,
      deletionRequestedAt: null,
    });
    expect(
      await sendMarketingEmail("u1", { subject: "s", text: "t", html: "h" }),
    ).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("make a token once and reuse it", async () => {
    db.user.findUnique
      .mockResolvedValueOnce({ emailToken: null })
      .mockResolvedValueOnce({ emailToken: "made" });
    expect(await emailToken("u1")).toBe("made");
    expect(db.user.updateMany).toHaveBeenCalledWith({
      where: { id: "u1", emailToken: null },
      data: { emailToken: expect.stringMatching(/^[\w-]{32}$/) },
    });
    db.user.findUnique.mockResolvedValueOnce({ emailToken: "made" });
    expect(await emailToken("u1")).toBe("made");
    expect(db.user.updateMany).toHaveBeenCalledTimes(1);
  });

  it("show the email partly hidden", () => {
    expect(maskEmail("asha@example.com")).toBe("a•••@example.com");
  });
});

describe("the unsubscribe link", () => {
  it("says whose it is, without sign-in", async () => {
    db.user.findUnique.mockResolvedValue(owner());
    const res = await request(app).get(`/api/emails/unsubscribe?t=${TOKEN}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ email: "a•••@example.com", subscribed: true });
    expect(db.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { emailToken: TOKEN } }),
    );
  });

  it("refuses an unknown or malformed token", async () => {
    db.user.findUnique.mockResolvedValue(null);
    expect(
      (await request(app).get(`/api/emails/unsubscribe?t=${TOKEN}`)).status,
    ).toBe(404);
    expect((await request(app).get("/api/emails/unsubscribe?t=x")).status).toBe(
      404,
    );
  });

  it("unsubscribes with one click on the page, and logs it", async () => {
    db.user.findUnique.mockResolvedValue(owner());
    const res = await request(app)
      .post("/api/emails/unsubscribe")
      .send({ t: TOKEN });
    expect(res.body).toEqual({ unsubscribeId: "un1" });
    expect(db.user.updateMany).toHaveBeenCalledWith({
      where: { id: "u1", marketingEmails: true },
      data: { marketingEmails: false, marketingEmailsAt: NOW },
    });
    expect(db.emailUnsubscribe.create).toHaveBeenCalledWith({
      data: { userId: "u1", source: "email_link" },
      select: { id: true },
    });
    expect(recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "email_preference_changed",
        detail: "Unsubscribed with the email's link",
      }),
    );
  });

  it("accepts the email app's own Unsubscribe button (a form post)", async () => {
    db.user.findUnique.mockResolvedValue(owner());
    const res = await request(app)
      .post(`/api/emails/unsubscribe?t=${TOKEN}`)
      .type("form")
      .send("List-Unsubscribe=One-Click");
    expect(res.status).toBe(200);
    expect(db.emailUnsubscribe.create).toHaveBeenCalledWith({
      data: { userId: "u1", source: "one_click" },
      select: { id: true },
    });
  });

  it("clicked twice: no second record, and the reason can still be saved", async () => {
    db.user.findUnique.mockResolvedValue(owner({ marketingEmails: false }));
    db.user.updateMany.mockResolvedValue({ count: 0 });
    db.emailUnsubscribe.findFirst.mockResolvedValue({ id: "un0" });
    const res = await request(app)
      .post("/api/emails/unsubscribe")
      .send({ t: TOKEN });
    expect(res.body).toEqual({ unsubscribeId: "un0" });
    expect(db.emailUnsubscribe.create).not.toHaveBeenCalled();
    expect(recordActivity).not.toHaveBeenCalled();
  });

  it("saves the reason and note on that person's own record only", async () => {
    db.user.findUnique.mockResolvedValue(owner({ marketingEmails: false }));
    const res = await request(app).post("/api/emails/unsubscribe/reason").send({
      t: TOKEN,
      unsubscribeId: "un1",
      reason: "too_many",
      note: "  Weekly is plenty  ",
    });
    expect(res.body).toEqual({ saved: true });
    expect(db.emailUnsubscribe.updateMany).toHaveBeenCalledWith({
      where: { id: "un1", userId: "u1" },
      data: { reason: "too_many", note: "Weekly is plenty" },
    });
  });

  it("refuses an unknown reason or a long note", async () => {
    for (const body of [
      { t: TOKEN, unsubscribeId: "un1", reason: "bored" },
      {
        t: TOKEN,
        unsubscribeId: "un1",
        reason: "other",
        note: "x".repeat(501),
      },
    ]) {
      const res = await request(app)
        .post("/api/emails/unsubscribe/reason")
        .send(body);
      expect(res.status).toBe(400);
    }
    expect(db.emailUnsubscribe.updateMany).not.toHaveBeenCalled();
  });

  it("can subscribe again", async () => {
    db.user.findUnique.mockResolvedValue(owner({ marketingEmails: false }));
    const res = await request(app)
      .post("/api/emails/resubscribe")
      .send({ t: TOKEN });
    expect(res.body).toEqual({ subscribed: true });
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { marketingEmails: true, marketingEmailsAt: NOW },
    });
  });
});

describe("turning them off on Profile", () => {
  it("records it and takes a reason", async () => {
    const off = await request(app)
      .put("/api/account/emails")
      .set("Cookie", cookie)
      .send({ marketingEmails: false });
    expect(off.body).toEqual({ marketingEmails: false, unsubscribeId: "un1" });
    expect(db.emailUnsubscribe.create).toHaveBeenCalledWith({
      data: { userId: "u1", source: "profile" },
      select: { id: true },
    });
    const why = await request(app)
      .post("/api/account/emails/reason")
      .set("Cookie", cookie)
      .send({ unsubscribeId: "un1", reason: "not_relevant" });
    expect(why.body).toEqual({ saved: true });
    expect(db.emailUnsubscribe.updateMany).toHaveBeenCalledWith({
      where: { id: "un1", userId: "u1" },
      data: { reason: "not_relevant", note: null },
    });
  });
});

describe("the unsubscribe report", () => {
  it("counts each reason, and only super admins see it", async () => {
    db.emailUnsubscribe.count.mockResolvedValueOnce(5).mockResolvedValueOnce(2);
    db.emailUnsubscribe.groupBy.mockResolvedValue([
      { reason: "too_many", _count: { _all: 3 } },
      { reason: null, _count: { _all: 2 } },
    ]);
    db.emailUnsubscribe.findMany.mockResolvedValue([
      {
        id: "un1",
        createdAt: NOW,
        source: "email_link",
        reason: "too_many",
        note: "Too often",
        user: { id: "u1", firstName: "Asha", lastName: "Rao" },
      },
    ]);
    const report = await unsubscribeReport(NOW);
    expect(report.total).toBe(5);
    expect(report.last30Days).toBe(2);
    expect(report.reasons).toEqual({
      too_many: 3,
      not_relevant: 0,
      not_asked: 0,
      done_applying: 0,
      other: 0,
      none: 2,
    });
    expect(report.latest[0]!.user).toEqual({ id: "u1", name: "Asha Rao" });

    vi.mocked(getSessionUser).mockResolvedValue({
      termsUpToDate: true,
      emailVerified: true,
      plan: "free",
      id: "a1",
      name: "Admin",
      email: "admin@example.com",
      role: "admin",
    });
    const res = await request(app)
      .get("/api/admin/unsubscribes")
      .set("Cookie", cookie);
    expect(res.status).toBe(403);
  });
});
