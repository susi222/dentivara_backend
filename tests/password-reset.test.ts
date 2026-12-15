import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

// --- Mock database and email: only the calls the reset routes make ---
const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn() },
  session: { deleteMany: vi.fn() },
  passwordResetToken: {
    create: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
    findFirst: vi.fn(),
    count: vi.fn(),
  },
  auditLog: { create: vi.fn(), count: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("../src/db", () => ({ getPrisma: () => db }));
const sendEmail = vi.hoisted(() => vi.fn());
vi.mock("../src/email/send", () => ({ sendEmail }));

import { createApp } from "../src/app";
import {
  hashResetCode,
  MAX_CODE_ATTEMPTS,
  newResetCode,
  RESET_CODE_TTL_MS,
  resetEmail,
} from "../src/auth/password-reset";
import { verifyPassword } from "../src/auth/password";
import { TERMS_VERSION } from "../src/legal/terms";

const app = createApp();

const account = {
  id: "u1",
  email: "priya@example.com",
  firstName: "Priya",
  lastName: "Sharma",
  role: "user",
  termsVersion: TERMS_VERSION,
  emailVerifiedAt: new Date("2026-12-01T00:00:00Z"),
  suspendedAt: null,
  deletionRequestedAt: null,
};
const SENT =
  "If an account exists for that email, we've sent it a 6-digit code. It expires in 10 minutes.";

beforeEach(() => {
  vi.clearAllMocks();
  db.$transaction.mockResolvedValue([]);
  db.passwordResetToken.count.mockResolvedValue(0);
  db.passwordResetToken.updateMany.mockResolvedValue({ count: 1 });
  sendEmail.mockResolvedValue(undefined);
});

describe("reset codes", () => {
  it("are 6 random digits", () => {
    const codes = new Set(Array.from({ length: 50 }, newResetCode));
    for (const code of codes) expect(code).toMatch(/^\d{6}$/);
    expect(codes.size).toBeGreaterThan(40);
  });

  it("are stored hashed with the user's id", () => {
    expect(hashResetCode("u1", "123456")).not.toBe(
      hashResetCode("u2", "123456"),
    );
    expect(hashResetCode("u1", "123456")).not.toContain("123456");
  });
});

describe("POST /api/auth/forgot-password", () => {
  const forgot = (email: string) =>
    request(app).post("/api/auth/forgot-password").send({ email });

  it("emails a code to an existing account", async () => {
    db.user.findUnique.mockResolvedValue(account);
    const res = await forgot("Priya@Example.com");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: SENT });

    expect(db.user.findUnique.mock.calls[0][0].where).toEqual({
      email: "priya@example.com",
    });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const email = sendEmail.mock.calls[0][0];
    expect(email.to).toBe("priya@example.com");
    const code = /\b(\d{6})\b/.exec(email.text)![1];
    expect(email.subject).toBe(`${code} is your DentiVara password reset code`);

    // Only the hash of the emailed code is stored, for 10 minutes.
    const { data } = db.passwordResetToken.create.mock.calls[0][0];
    expect(data.codeHash).toBe(hashResetCode("u1", code));
    expect(data.userId).toBe("u1");
    const ttl = data.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(RESET_CODE_TTL_MS - 60_000);
    expect(ttl).toBeLessThanOrEqual(RESET_CODE_TTL_MS);
    // Earlier codes stop working.
    expect(db.passwordResetToken.updateMany.mock.calls[0][0].where.userId).toBe(
      "u1",
    );
  });

  it("gives the same answer, after the same wait, for an unknown email", async () => {
    db.user.findUnique.mockResolvedValue(null);
    const started = Date.now();
    const res = await forgot("nobody@example.com");
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: SENT });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it.each([
    ["suspended", { suspendedAt: new Date() }],
    ["being deleted", { deletionRequestedAt: new Date() }],
  ])("sends nothing to an account that is %s", async (_label, change) => {
    db.user.findUnique.mockResolvedValue({ ...account, ...change });
    const res = await forgot("priya@example.com");
    expect(res.body).toEqual({ message: SENT });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("stops sending after 3 codes to one account in 15 minutes", async () => {
    db.user.findUnique.mockResolvedValue(account);
    db.passwordResetToken.count.mockImplementation(({ where }) =>
      Promise.resolve(where.userId ? 3 : 0),
    );
    const res = await forgot("priya@example.com");
    expect(res.body).toEqual({ message: SENT });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("doesn't reveal an email failure", async () => {
    db.user.findUnique.mockResolvedValue(account);
    sendEmail.mockRejectedValue(new Error("SMTP down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await forgot("priya@example.com");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: SENT });
    spy.mockRestore();
  });

  it("rejects a malformed email", async () => {
    const res = await forgot("not-an-email");
    expect(res.status).toBe(400);
    expect(res.body.errors.email).toBeDefined();
  });
});

describe("POST /api/auth/reset-password", () => {
  const reset = (body: object) =>
    request(app).post("/api/auth/reset-password").send(body);
  const body = {
    email: "Priya@Example.com",
    code: "123 456",
    password: "newpass2027",
    confirmPassword: "newpass2027",
  };
  const activeCode = (code = "123456") =>
    db.passwordResetToken.findFirst.mockResolvedValue({
      id: "t1",
      codeHash: hashResetCode("u1", code),
    });

  it("sets the new password with the right code, ends every session and uses up the code", async () => {
    db.user.findUnique.mockResolvedValue(account);
    activeCode();
    const res = await reset(body);
    expect(res.status).toBe(204);

    // The newest code that hasn't expired is the one checked.
    const query = db.passwordResetToken.findFirst.mock.calls[0][0];
    expect(query.where.userId).toBe("u1");
    expect(query.where.expiresAt.gt).toBeInstanceOf(Date);
    expect(query.orderBy).toEqual({ createdAt: "desc" });

    const { where, data } = db.user.update.mock.calls[0][0];
    expect(where).toEqual({ id: "u1" });
    expect(await verifyPassword("newpass2027", data.passwordHash)).toBe(true);
    // A new password also unlocks an account locked by failed sign-ins.
    expect(data.signInLockedAt).toBeNull();
    expect(db.passwordResetToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: "u1" },
    });
    expect(db.session.deleteMany).toHaveBeenCalledWith({
      where: { userId: "u1" },
    });
    expect(db.auditLog.create.mock.calls[0][0].data).toEqual(
      expect.objectContaining({ action: "password_changed", actorId: "u1" }),
    );
  });

  it("counts the try before comparing, so the 5-try limit holds", async () => {
    db.user.findUnique.mockResolvedValue(account);
    activeCode();
    await reset(body);
    expect(db.passwordResetToken.updateMany).toHaveBeenCalledWith({
      where: { id: "t1", attempts: { lt: MAX_CODE_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
  });

  it("refuses a wrong code without changing anything", async () => {
    db.user.findUnique.mockResolvedValue(account);
    activeCode("999999");
    const res = await reset(body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("invalid_code");
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("refuses the right code once its tries are used up", async () => {
    db.user.findUnique.mockResolvedValue(account);
    activeCode();
    db.passwordResetToken.updateMany.mockResolvedValue({ count: 0 });
    const res = await reset(body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("invalid_code");
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it.each([
    [
      "no active code",
      () => db.passwordResetToken.findFirst.mockResolvedValue(null),
    ],
    ["an unknown email", () => db.user.findUnique.mockResolvedValue(null)],
    [
      "a suspended account",
      () =>
        db.user.findUnique.mockResolvedValue({
          ...account,
          suspendedAt: new Date(),
        }),
    ],
  ])("answers alike for %s", async (_label, arrange) => {
    db.user.findUnique.mockResolvedValue(account);
    activeCode();
    arrange();
    const res = await reset(body);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      message:
        "That code is wrong or has expired. Check the latest email, or ask for a new code.",
      code: "invalid_code",
    });
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("checks the code's format and the password rules first", async () => {
    const res = await reset({
      email: "priya@example.com",
      code: "12ab",
      password: "short",
      confirmPassword: "different",
    });
    expect(res.status).toBe(400);
    expect(res.body.errors.code).toEqual(["The code is 6 digits."]);
    expect(res.body.errors.password).toBeDefined();
    expect(res.body.errors.confirmPassword).toEqual([
      "Passwords do not match.",
    ]);
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });
});

describe("the reset email", () => {
  it("shows the code and escapes the name", () => {
    const email = resetEmail("a@example.com", "<b>Ann</b>", "048213");
    expect(email.subject).toBe("048213 is your DentiVara password reset code");
    expect(email.text).toContain("048213");
    expect(email.html).toContain("048213");
    expect(email.html).toContain("&lt;b&gt;Ann&lt;/b&gt;");
    expect(email.html).not.toContain("<b>Ann</b>");
  });
});
