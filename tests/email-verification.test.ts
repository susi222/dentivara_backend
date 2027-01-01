import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// --- Mock database: only the calls sign-up and email verification make ---
const db = vi.hoisted(() => ({
  user: {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    delete: vi.fn(),
  },
  session: { create: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
  appliedSchool: { deleteMany: vi.fn() },
  interviewPrepProgress: { deleteMany: vi.fn() },
  emailUnsubscribe: { updateMany: vi.fn() },
  emailVerificationCode: {
    updateMany: vi.fn(),
    create: vi.fn(),
    count: vi.fn(),
    findFirst: vi.fn(),
    deleteMany: vi.fn(),
  },
  savedSchool: { findMany: vi.fn(), deleteMany: vi.fn() },
  pendingSignup: {
    deleteMany: vi.fn(),
    create: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    delete: vi.fn(),
  },
  auditLog: {
    create: vi.fn(),
    count: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  $transaction: vi.fn(),
  $executeRaw: vi.fn(),
}));
vi.mock("../src/db", () => ({ getPrisma: () => db }));
const sendEmail = vi.hoisted(() => vi.fn());
vi.mock("../src/email/send", () => ({ sendEmail }));

import { createApp } from "../src/app";
import { canReceiveEmail } from "../src/auth/email-verification";
import { env } from "../src/env";
import { DUPLICATE_PHONE, phoneKey, phoneNumber } from "../src/auth/phone";
import { hashResetCode } from "../src/auth/password-reset";
import { SESSION_COOKIE } from "../src/auth/session";
import { SIGNUP_COOKIE } from "../src/auth/pending-signup";
import { hashPassword } from "../src/auth/password";
import { registerSchema } from "../src/auth/validation";
import { TERMS_VERSION } from "../src/legal/terms";

const app = createApp();
const cookie = `${SESSION_COOKIE}=token`;

const signup = {
  firstName: "Priya",
  lastName: "Sharma",
  email: "priya@mailbox.org",
  phone: "+91 98765 43210",
  password: "dental2026",
  confirmPassword: "dental2026",
  acceptTerms: true,
};

const row = {
  id: "u1",
  firstName: "Priya",
  lastName: "Sharma",
  email: "priya@mailbox.org",
  role: "user",
  termsVersion: TERMS_VERSION,
  emailVerifiedAt: null as Date | null,
};

function signedInAs(user: Partial<typeof row> = {}) {
  db.session.findUnique.mockResolvedValue({
    expiresAt: new Date(Date.now() + 60_000),
    user: { ...row, ...user },
  });
}

/** The code stored for u1, as the database keeps it (hashed). */
function storedCode(code: string, attemptsLeft = true) {
  db.emailVerificationCode.findFirst.mockResolvedValue({
    id: "c1",
    codeHash: hashResetCode("u1", code),
  });
  db.emailVerificationCode.updateMany.mockResolvedValue({
    count: attemptsLeft ? 1 : 0,
  });
}

const logged = () =>
  db.auditLog.create.mock.calls.map(([arg]) => arg.data.action);

beforeEach(() => {
  vi.clearAllMocks();
  db.auditLog.count.mockResolvedValue(0);
  db.auditLog.findFirst.mockResolvedValue(null);
  db.auditLog.findMany.mockResolvedValue([]);
  db.user.findUnique.mockResolvedValue(null);
  db.user.create.mockResolvedValue(row);
  db.savedSchool.findMany.mockResolvedValue([]);
  db.$transaction.mockImplementation((arg: unknown) =>
    typeof arg === "function" ? arg(db) : Promise.all(arg as unknown[]),
  );
  db.emailVerificationCode.updateMany.mockResolvedValue({ count: 1 });
  db.emailVerificationCode.count.mockResolvedValue(0);
  sendEmail.mockResolvedValue(undefined);
  db.pendingSignup.findUnique.mockResolvedValue(null);
  db.pendingSignup.updateMany.mockResolvedValue({ count: 1 });
});

/** This browser's pending sign-up (p1), with code 482913 emailed. */
const pendingRow = (over: Record<string, unknown> = {}) => ({
  id: "p1",
  email: "priya@mailbox.org",
  firstName: "Priya",
  lastName: "Sharma",
  phone: "+91 98765 43210",
  phoneKey: "+919876543210",
  passwordHash: "hash",
  termsVersion: TERMS_VERSION,
  codeHash: hashResetCode("p1", "482913"),
  codeExpiresAt: new Date(Date.now() + 60_000),
  attempts: 0,
  sends: 1,
  sendWindowStart: new Date(),
  createdAt: new Date(),
  expiresAt: new Date(Date.now() + 60_000),
  ...over,
});
const signupCookie = `${SIGNUP_COOKIE}=tok`;

describe("phone number at sign-up", () => {
  it("is required", () => {
    const noPhone: Partial<typeof signup> = { ...signup };
    delete noPhone.phone;
    const result = registerSchema.safeParse(noPhone);
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ["phone"],
        message: "Enter your phone number.",
      }),
    );
  });

  it.each(["98765 43210", "call me", "+", "+()"])(
    "needs a full number with its country code: refuses %j",
    (phone) => {
      expect(phoneNumber.safeParse(phone).error?.issues[0].message).toBe(
        "Enter your phone number with its country code, e.g. +91 98765 43210.",
      );
    },
  );

  // The website's rules, by country (frontend tests/unit/phone.test.ts has the same cases).
  it.each([
    ["+91 98765", "India mobile numbers have 10 digits, e.g. 81234 56789."],
    [
      "+91 98765 43210 1",
      "India mobile numbers have 10 digits, e.g. 81234 56789.",
    ],
    [
      "+91 12345 67890",
      "Enter a mobile number. That one looks like a landline or service number.",
    ],
    [
      "+1 23",
      "United States mobile numbers have 10 digits, e.g. 201 555 0123.",
    ],
    [
      "+12345678901234567",
      "United States mobile numbers have 10 digits, e.g. 201 555 0123.",
    ],
    [
      "+1 1800 555 0123", // toll-free
      "Enter a mobile number. That one looks like a landline or service number.",
    ],
    [
      "+1 016 555 0123",
      "That isn't a valid United States mobile number. Check the number (e.g. 201 555 0123).",
    ],
    [
      "+971 50 123 45",
      "United Arab Emirates mobile numbers have 9 digits, e.g. 50 123 4567.",
    ],
  ])("checks the number for its country: refuses %j", (phone, message) => {
    expect(phoneNumber.safeParse(phone).error?.issues[0].message).toBe(message);
  });

  it.each([
    ["+91 98765 43210", "+91 98765 43210"],
    ["+919876543210", "+91 98765 43210"],
    ["+1 (202) 555-0123", "+1 202 555 0123"],
    ["+44 7400 123456", "+44 7400 123456"],
    ["+971 50 123 4567", "+971 50 123 4567"],
  ])("accepts %j, stored as %j", (phone, stored) => {
    expect(phoneNumber.safeParse(phone).data).toBe(stored);
  });

  it("treats the same number written differently as one number", () => {
    expect(phoneKey("+91 98765 43210")).toBe("+919876543210");
    expect(phoneKey("+91-98765-43210")).toBe(phoneKey("+919876543210"));
  });

  it("refuses a number another account already uses, even with a different email", async () => {
    db.user.findUnique.mockImplementation(({ where }) =>
      Promise.resolve(where.phoneKey === "+919876543210" ? { id: "u9" } : null),
    );
    const res = await request(app)
      .post("/api/auth/register")
      .send({
        ...signup,
        email: "someone.else@example.com",
        phone: "+91-98765-43210",
      });
    expect(res.status).toBe(409);
    expect(res.body.errors).toEqual({ phone: [DUPLICATE_PHONE] });
    expect(DUPLICATE_PHONE).toBe(
      "An account with this phone number already exists. Log in instead, or use a different number.",
    );
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it("lets a new sign-up replace an account whose email was never confirmed", async () => {
    // e.g. someone mistyped their email, and signs up again with the right one.
    const unconfirmed = {
      id: "u9",
      email: "pirya@example.com",
      role: "user",
      emailVerifiedAt: null,
      deletionRequestedAt: null,
    };
    db.user.findUnique.mockImplementation(({ where }) =>
      Promise.resolve(where.phoneKey ? unconfirmed : null),
    );
    const res = await request(app).post("/api/auth/register").send(signup);
    expect(res.status).toBe(202);
    expect(db.user.delete).toHaveBeenCalledWith({ where: { id: "u9" } });
    expect(db.pendingSignup.create).toHaveBeenCalled();
  });

  it("replaces an earlier pending sign-up with the same email or phone number", async () => {
    await request(app).post("/api/auth/register").send(signup);
    expect(db.pendingSignup.deleteMany).toHaveBeenCalledWith({
      where: {
        OR: [{ email: "priya@mailbox.org" }, { phoneKey: "+919876543210" }],
      },
    });
  });

  it("keeps a confirmed account's number, and doesn't touch that account", async () => {
    db.user.findUnique.mockImplementation(({ where }) =>
      Promise.resolve(
        where.phoneKey
          ? {
              id: "u9",
              email: "other@example.com",
              role: "user",
              emailVerifiedAt: new Date(),
              deletionRequestedAt: null,
            }
          : null,
      ),
    );
    const res = await request(app).post("/api/auth/register").send(signup);
    expect(res.status).toBe(409);
    expect(db.user.delete).not.toHaveBeenCalled();
  });

  it("names both fields when the email and the phone are both taken", async () => {
    db.user.findUnique.mockResolvedValue({ id: "u9" });
    const res = await request(app).post("/api/auth/register").send(signup);
    expect(res.status).toBe(409);
    expect(res.body.errors).toEqual({
      email: ["An account with this email already exists."],
      phone: [DUPLICATE_PHONE],
    });
  });
});

describe("verification email at sign-up", () => {
  it("emails a 6-digit code, and makes no account until it is entered", async () => {
    const res = await request(app).post("/api/auth/register").send(signup);
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ email: "priya@mailbox.org" });
    expect(db.user.create).not.toHaveBeenCalled();

    expect(sendEmail).toHaveBeenCalledTimes(1);
    const email = sendEmail.mock.calls[0][0];
    expect(email.to).toBe("priya@mailbox.org");
    const code = email.subject.match(
      /^(\d{6}) is your DentiVara verification code$/,
    )?.[1];
    expect(code).toBeDefined();
    expect(email.text).toContain(code);
    // Only a hash of the code is stored, with the pending sign-up.
    const { data } = db.pendingSignup.create.mock.calls[0][0];
    expect(data.codeHash).toBe(hashResetCode(data.id, code!));
    expect(data.codeHash).not.toContain(code);
    // It waits 24 hours at most.
    expect(data.expiresAt.getTime() - Date.now()).toBeGreaterThan(
      23 * 60 * 60 * 1000,
    );
  });

  it("still keeps the sign-up when the email can't be sent (a new code can be asked for)", async () => {
    sendEmail.mockRejectedValue(new Error("SMTP down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await request(app).post("/api/auth/register").send(signup);
    expect(res.status).toBe(202);
  });
});

describe("until the email is verified", () => {
  it("the rest of the API refuses with a clear reason", async () => {
    signedInAs();
    const res = await request(app).get("/api/saved").set("Cookie", cookie);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      error: "Please verify your email address first.",
      code: "email_unverified",
    });
  });

  it("the app can still tell who is signed in", async () => {
    signedInAs();
    const res = await request(app).get("/api/auth/me").set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: "u1", emailVerified: false });
  });

  it("does not apply to staff", async () => {
    signedInAs({ role: "admin" });
    const res = await request(app).get("/api/auth/me").set("Cookie", cookie);
    expect(res.body.user.emailVerified).toBe(true);
  });

  it("a verified account uses the API as before", async () => {
    // A paid plan, so the saved list needs no Free-plan lookups.
    signedInAs({
      emailVerifiedAt: new Date(),
      plan: "premium",
      planExpiresAt: new Date(Date.now() + 86_400_000),
    } as Partial<typeof row>);
    const res = await request(app).get("/api/saved").set("Cookie", cookie);
    expect(res.status).toBe(200);
  });
});

describe("POST /api/auth/verify-email", () => {
  it("verifies the account with the right code", async () => {
    signedInAs();
    storedCode("482913");
    const res = await request(app)
      .post("/api/auth/verify-email")
      .set("Cookie", cookie)
      .send({ code: " 482 913 " });
    expect(res.status).toBe(200);
    expect(res.body.user.emailVerified).toBe(true);
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { emailVerifiedAt: expect.any(Date) },
    });
    // The used code can't be used again.
    expect(db.emailVerificationCode.deleteMany).toHaveBeenCalledWith({
      where: { userId: "u1" },
    });
    expect(logged()).toContain("email_verified");
  });

  it("refuses a wrong code", async () => {
    signedInAs();
    storedCode("482913");
    const res = await request(app)
      .post("/api/auth/verify-email")
      .set("Cookie", cookie)
      .send({ code: "111111" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      message:
        "That code is wrong or has expired. Check the latest email, or send a new code.",
      code: "invalid_code",
    });
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("refuses even the right code after 5 wrong tries", async () => {
    signedInAs();
    storedCode("482913", false);
    const res = await request(app)
      .post("/api/auth/verify-email")
      .set("Cookie", cookie)
      .send({ code: "482913" });
    expect(res.status).toBe(400);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("refuses when there is no current code (expired)", async () => {
    signedInAs();
    db.emailVerificationCode.findFirst.mockResolvedValue(null);
    const res = await request(app)
      .post("/api/auth/verify-email")
      .set("Cookie", cookie)
      .send({ code: "482913" });
    expect(res.status).toBe(400);
  });

  it("asks for the code when none is given", async () => {
    signedInAs();
    const res = await request(app)
      .post("/api/auth/verify-email")
      .set("Cookie", cookie)
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.errors.code).toBeDefined();
  });

  it("does nothing for an account already verified", async () => {
    signedInAs({ emailVerifiedAt: new Date() });
    const res = await request(app)
      .post("/api/auth/verify-email")
      .set("Cookie", cookie)
      .send({ code: "000000" });
    expect(res.status).toBe(200);
    expect(res.body.user.emailVerified).toBe(true);
    expect(db.emailVerificationCode.findFirst).not.toHaveBeenCalled();
  });

  it("says the sign-up has expired when there is neither a session nor a pending sign-up", async () => {
    const res = await request(app)
      .post("/api/auth/verify-email")
      .send({ code: "482913" });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("signup_expired");
  });
});

describe("a pending sign-up", () => {
  const verify = (code: string) =>
    request(app)
      .post("/api/auth/verify-email")
      .set("Cookie", signupCookie)
      .send({ code });

  it("becomes a verified account with the right code", async () => {
    db.pendingSignup.findUnique.mockResolvedValue(pendingRow());
    db.user.create.mockResolvedValue({ ...row, emailVerifiedAt: new Date() });
    const res = await verify("482913");
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ id: "u1", emailVerified: true });
    expect(db.user.create.mock.calls[0][0].data.emailVerifiedAt).toBeInstanceOf(
      Date,
    );
    expect(db.pendingSignup.delete).toHaveBeenCalledWith({
      where: { id: "p1" },
    });
    expect(db.session.create).toHaveBeenCalled();
    expect(logged()).toEqual(["user_registered"]);
  });

  it("makes no account with a wrong code", async () => {
    db.pendingSignup.findUnique.mockResolvedValue(pendingRow());
    const res = await verify("111111");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("invalid_code");
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it("refuses even the right code after 5 tries, or once the code has expired", async () => {
    db.pendingSignup.findUnique.mockResolvedValue(pendingRow());
    db.pendingSignup.updateMany.mockResolvedValue({ count: 0 });
    expect((await verify("482913")).status).toBe(400);
    expect(db.pendingSignup.updateMany).toHaveBeenCalledWith({
      where: {
        id: "p1",
        codeExpiresAt: { gt: expect.any(Date) },
        attempts: { lt: 5 },
      },
      data: { attempts: { increment: 1 } },
    });
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it("is gone after 24 hours", async () => {
    db.pendingSignup.findUnique.mockResolvedValue(
      pendingRow({ expiresAt: new Date(Date.now() - 1000) }),
    );
    const res = await verify("482913");
    expect(res.status).toBe(404);
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it("accepts the QA master code when it is set, and the log says so", async () => {
    env.MASTER_EMAIL_CODE = "135790";
    try {
      db.pendingSignup.findUnique.mockResolvedValue(pendingRow());
      db.user.create.mockResolvedValue({ ...row, emailVerifiedAt: new Date() });
      expect((await verify("135790")).status).toBe(201);
      expect(db.auditLog.create.mock.calls.at(-1)?.[0].data).toMatchObject({
        action: "user_registered",
        detail: "email confirmed with the QA master code",
      });
    } finally {
      env.MASTER_EMAIL_CODE = undefined;
    }
  });

  it("can get a new code, up to 4 in 15 minutes", async () => {
    db.pendingSignup.findUnique.mockResolvedValue(pendingRow());
    const res = await request(app)
      .post("/api/auth/resend-verification")
      .set("Cookie", signupCookie);
    expect(res.status).toBe(200);
    expect(res.body.message).toBe(
      "We've sent a new code to priya@mailbox.org.",
    );
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(db.pendingSignup.update.mock.calls[0][0].data).toMatchObject({
      attempts: 0,
      sends: { increment: 1 },
    });

    db.pendingSignup.findUnique.mockResolvedValue(pendingRow({ sends: 4 }));
    const again = await request(app)
      .post("/api/auth/resend-verification")
      .set("Cookie", signupCookie);
    expect(again.status).toBe(429);
  });

  it("tells the verification page its email, and can be cancelled", async () => {
    db.pendingSignup.findUnique.mockResolvedValue(pendingRow());
    const res = await request(app)
      .get("/api/auth/signup")
      .set("Cookie", signupCookie);
    expect(res.body).toEqual({ email: "priya@mailbox.org" });

    const del = await request(app)
      .delete("/api/auth/signup")
      .set("Cookie", signupCookie);
    expect(del.status).toBe(204);
    expect(db.pendingSignup.deleteMany).toHaveBeenCalled();
  });

  it("logging in with its email and password leads back to the code page", async () => {
    db.pendingSignup.findUnique.mockResolvedValue(
      pendingRow({ passwordHash: await hashPassword("dental2026") }),
    );
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "priya@mailbox.org", password: "dental2026" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("verify_email");
    const cookies = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
    expect(cookies.some((c) => c.startsWith(`${SIGNUP_COOKIE}=`))).toBe(true);
    expect(cookies.some((c) => c.startsWith(`${SESSION_COOKIE}=`))).toBe(false);
  });
});

describe("POST /api/auth/resend-verification", () => {
  it("emails a new code", async () => {
    signedInAs();
    db.user.findUnique.mockResolvedValue({ firstName: "Priya" });
    const res = await request(app)
      .post("/api/auth/resend-verification")
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body.message).toBe(
      "We've sent a new code to priya@mailbox.org.",
    );
    expect(sendEmail).toHaveBeenCalledTimes(1);
    // Earlier codes stop working.
    expect(db.emailVerificationCode.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", expiresAt: { gt: expect.any(Date) } },
      data: { expiresAt: expect.any(Date) },
    });
  });

  it("stops after 4 codes in 15 minutes", async () => {
    signedInAs();
    db.emailVerificationCode.count.mockResolvedValue(4);
    const res = await request(app)
      .post("/api/auth/resend-verification")
      .set("Cookie", cookie);
    expect(res.status).toBe(429);
    expect(res.body.message).toBe(
      "You've asked for several codes in a short time. Please wait 15 minutes, then try again.",
    );
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("says so when the email can't be sent", async () => {
    signedInAs();
    sendEmail.mockRejectedValue(new Error("SMTP down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await request(app)
      .post("/api/auth/resend-verification")
      .set("Cookie", cookie);
    expect(res.status).toBe(502);
  });
});

describe("QA master code (MASTER_EMAIL_CODE)", () => {
  const verify = (code: string) =>
    request(app)
      .post("/api/auth/verify-email")
      .set("Cookie", cookie)
      .send({ code });

  afterEach(() => {
    env.MASTER_EMAIL_CODE = undefined;
  });

  it("confirms any email when it is set, and the activity log says so", async () => {
    env.MASTER_EMAIL_CODE = "135790";
    signedInAs();
    storedCode("482913");
    const res = await verify("135790");
    expect(res.status).toBe(200);
    expect(res.body.user.emailVerified).toBe(true);
    const entry = db.auditLog.create.mock.calls.at(-1)?.[0].data;
    expect(entry).toMatchObject({
      action: "email_verified",
      detail: "with the QA master code",
    });
  });

  it("the emailed code still works, and is logged without the note", async () => {
    env.MASTER_EMAIL_CODE = "135790";
    signedInAs();
    storedCode("482913");
    expect((await verify("482913")).status).toBe(200);
    expect(db.auditLog.create.mock.calls.at(-1)?.[0].data.detail).toBeNull();
  });

  it("does nothing when it isn't set", async () => {
    signedInAs();
    storedCode("482913");
    expect((await verify("135790")).status).toBe(400);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("can't be guessed: tries count toward the code's 5-try limit", async () => {
    env.MASTER_EMAIL_CODE = "135790";
    signedInAs();
    storedCode("482913", false);
    expect((await verify("135790")).status).toBe(400);
    expect(db.user.update).not.toHaveBeenCalled();
  });
});

describe("test addresses", () => {
  it("get no email (it could never arrive); real addresses do", async () => {
    expect(canReceiveEmail("qa1@example.com")).toBe(false);
    expect(canReceiveEmail("a@sub.example.org")).toBe(true);
    expect(canReceiveEmail("a@mail.test")).toBe(false);
    expect(canReceiveEmail("a@nowhere.invalid")).toBe(false);
    expect(canReceiveEmail("a@gmail.com")).toBe(true);
    expect(canReceiveEmail("a@examples.com")).toBe(true);

    const res = await request(app)
      .post("/api/auth/register")
      .send({ ...signup, email: "qa1@example.com" });
    expect(res.status).toBe(202);
    expect(db.pendingSignup.create).toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
