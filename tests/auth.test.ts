import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

// --- Mock database: only the calls the auth routes make ---
const db = vi.hoisted(() => ({
  user: {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  session: { create: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
  emailVerificationCode: {
    updateMany: vi.fn(),
    create: vi.fn(),
    count: vi.fn(),
    findFirst: vi.fn(),
    deleteMany: vi.fn(),
  },
  pendingSignup: {
    deleteMany: vi.fn(),
    create: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    delete: vi.fn(),
  },
  $transaction: vi.fn(),
  $executeRaw: vi.fn(),
  auditLog: {
    create: vi.fn(),
    count: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
  },
}));
vi.mock("../src/db", () => ({ getPrisma: () => db }));
const sendEmail = vi.hoisted(() => vi.fn());
vi.mock("../src/email/send", () => ({ sendEmail }));

import { createApp } from "../src/app";
import { hashPassword, verifyPassword } from "../src/auth/password";
import { hashResetCode } from "../src/auth/password-reset";
import { SIGNUP_COOKIE } from "../src/auth/pending-signup";
import { hashToken, SESSION_COOKIE } from "../src/auth/session";
import { loginSchema, registerSchema } from "../src/auth/validation";
import { TERMS_VERSION } from "../src/legal/terms";

const app = createApp();

const validSignup = {
  firstName: "Priya",
  lastName: "Sharma",
  email: "Priya@Example.com",
  phone: "+91 98765 43210",
  password: "dental2026",
  confirmPassword: "dental2026",
  acceptTerms: true,
};

/** The user as the API returns it (a display name built from first + last). */
const user = {
  id: "u1",
  name: "Priya Sharma",
  email: "priya@example.com",
  role: "user",
  // They agreed to the current terms, so the app does not ask again.
  termsUpToDate: true,
  emailVerified: true,
  plan: "free" as const,
};
/** The same user as a database row. */
const userRow = {
  id: "u1",
  firstName: "Priya",
  lastName: "Sharma",
  email: "priya@example.com",
  role: "user",
  termsVersion: TERMS_VERSION,
  emailVerifiedAt: new Date("2026-12-01T00:00:00Z"),
};

/** The session token from a response's Set-Cookie header, if one was set. */
function sessionCookie(res: request.Response): string | undefined {
  const cookies = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
  return cookies.find((c) => c.startsWith(`${SESSION_COOKIE}=`));
}

beforeEach(() => {
  vi.clearAllMocks();
  db.auditLog.count.mockResolvedValue(0);
  db.auditLog.findFirst.mockResolvedValue(null);
  db.auditLog.findMany.mockResolvedValue([]);
  db.user.updateMany.mockResolvedValue({ count: 1 });
  sendEmail.mockResolvedValue(undefined);
  db.$transaction.mockImplementation((arg: unknown) =>
    typeof arg === "function" ? arg(db) : Promise.all(arg as unknown[]),
  );
  db.emailVerificationCode.updateMany.mockResolvedValue({ count: 1 });
  db.emailVerificationCode.count.mockResolvedValue(0);
  db.pendingSignup.findUnique.mockResolvedValue(null);
});

describe("validation", () => {
  it("requires every sign-up field", () => {
    const result = registerSchema.safeParse({
      firstName: "",
      lastName: "",
      email: "",
      password: "",
    });
    expect(result.success).toBe(false);
    const fields = result.error!.issues.map((issue) => issue.path[0]);
    expect(fields).toEqual(
      expect.arrayContaining(["firstName", "lastName", "email", "password"]),
    );
  });

  it("requires the confirmation to match the password", () => {
    const result = registerSchema.safeParse({
      ...validSignup,
      confirmPassword: "dental2027",
    });
    expect(result.error!.issues).toEqual([
      expect.objectContaining({
        path: ["confirmPassword"],
        message: "Passwords do not match.",
      }),
    ]);
  });

  it("normalizes email to lower case", () => {
    expect(registerSchema.parse(validSignup).email).toBe("priya@example.com");
  });

  it("rejects weak passwords and invalid emails", () => {
    expect(
      registerSchema.safeParse({ ...validSignup, password: "short1" }).success,
    ).toBe(false);
    expect(
      registerSchema.safeParse({ ...validSignup, password: "lettersonly" })
        .success,
    ).toBe(false);
    expect(
      loginSchema.safeParse({ email: "not-an-email", password: "x" }).success,
    ).toBe(false);
  });
});

describe("password hashing", () => {
  it("stores a bcrypt hash, never the plain password, and verifies it", async () => {
    const hash = await hashPassword("dental2026");
    expect(hash).not.toContain("dental2026");
    expect(hash).toMatch(/^\$2[aby]\$12\$/);
    expect(await verifyPassword("dental2026", hash)).toBe(true);
    expect(await verifyPassword("wrong-password1", hash)).toBe(false);
  });
});

describe("POST /api/auth/register", () => {
  it("makes no account yet: keeps the sign-up as pending, with a hashed password", async () => {
    db.user.findUnique.mockResolvedValue(null);

    const res = await request(app).post("/api/auth/register").send(validSignup);

    // The account is only made once the emailed code is entered.
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ email: "priya@example.com" });
    expect(db.user.create).not.toHaveBeenCalled();
    expect(db.session.create).not.toHaveBeenCalled();
    expect(sessionCookie(res)).toBeUndefined();

    const { data } = db.pendingSignup.create.mock.calls[0][0];
    expect(data).toMatchObject({
      firstName: "Priya",
      lastName: "Sharma",
      email: "priya@example.com",
      phone: "+91 98765 43210",
      phoneKey: "+919876543210",
    });
    // Which Terms and Privacy Policy they agreed to is kept.
    expect(data.termsVersion).toBe(TERMS_VERSION);
    expect(data.passwordHash).not.toBe(validSignup.password);
    expect(await verifyPassword(validSignup.password, data.passwordHash)).toBe(
      true,
    );

    // The browser gets a sign-up cookie with a random token; only its hash is stored.
    const cookie = ([] as string[])
      .concat(res.headers["set-cookie"] ?? [])
      .find((c) => c.startsWith(`${SIGNUP_COOKIE}=`))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const token = cookie.split(";")[0].split("=")[1];
    expect(data.tokenHash).toBe(hashToken(token));
  });

  it("makes the account, already verified, once the code is entered, and signs them in", async () => {
    db.pendingSignup.findUnique.mockResolvedValue({
      id: "p1",
      email: "priya@example.com",
      firstName: "Priya",
      lastName: "Sharma",
      phone: "+91 98765 43210",
      phoneKey: "+919876543210",
      passwordHash: "hash",
      termsVersion: TERMS_VERSION,
      codeHash: hashResetCode("p1", "482913"),
      createdAt: new Date("2026-12-17T10:00:00Z"),
      expiresAt: new Date(Date.now() + 60_000),
    });
    db.pendingSignup.updateMany.mockResolvedValue({ count: 1 });
    db.user.create.mockResolvedValue(userRow);

    const res = await request(app)
      .post("/api/auth/verify-email")
      .set("Cookie", `${SIGNUP_COOKIE}=tok`)
      .send({ code: "482913" });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ user });
    const { data } = db.user.create.mock.calls[0][0];
    expect(data).toMatchObject({
      email: "priya@example.com",
      phoneKey: "+919876543210",
      passwordHash: "hash",
      termsVersion: TERMS_VERSION,
      termsAcceptedAt: new Date("2026-12-17T10:00:00Z"),
    });
    expect(data.emailVerifiedAt).toBeInstanceOf(Date);
    expect(db.pendingSignup.delete).toHaveBeenCalledWith({
      where: { id: "p1" },
    });
    const cookie = sessionCookie(res)!;
    const token = cookie.split(";")[0].split("=")[1];
    expect(db.session.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tokenHash: hashToken(token),
        userId: "u1",
      }),
    });
  });

  it("returns field errors when fields are missing", async () => {
    const res = await request(app)
      .post("/api/auth/register")
      .send({ firstName: "", lastName: "", email: "a@b.co", password: "" });

    expect(res.status).toBe(400);
    expect(res.body.errors.firstName).toBeDefined();
    expect(res.body.errors.lastName).toBeDefined();
    expect(res.body.errors.password).toBeDefined();
    expect(db.user.create).not.toHaveBeenCalled();
    expect(sessionCookie(res)).toBeUndefined();
  });

  it("requires agreeing to the Terms and Privacy Policy", async () => {
    for (const acceptTerms of [undefined, false, "false", ""]) {
      const res = await request(app)
        .post("/api/auth/register")
        .send({ ...validSignup, acceptTerms });
      expect(res.status).toBe(400);
      expect(res.body.errors.acceptTerms).toEqual([
        "Please agree to the Terms of Service and Privacy Policy to create an account.",
      ]);
    }
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it("accepts the browser form's consent value", () => {
    expect(
      registerSchema.safeParse({ ...validSignup, acceptTerms: "true" }).success,
    ).toBe(true);
  });

  it("does not create the user when passwords do not match", async () => {
    const res = await request(app)
      .post("/api/auth/register")
      .send({ ...validSignup, confirmPassword: "different1" });

    expect(res.status).toBe(400);
    expect(res.body.errors.confirmPassword).toEqual([
      "Passwords do not match.",
    ]);
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it("prevents duplicate registrations with the same email", async () => {
    db.user.findUnique.mockImplementation(({ where }) =>
      Promise.resolve(where.email ? { id: "existing" } : null),
    );

    const res = await request(app).post("/api/auth/register").send(validSignup);

    expect(res.status).toBe(409);
    expect(res.body.errors.email).toEqual([
      "An account with this email already exists.",
    ]);
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it("points a closed account's email to logging in, which restores it", async () => {
    db.user.findUnique.mockImplementation(({ where }) =>
      Promise.resolve(
        where.email
          ? { id: "existing", deletionRequestedAt: new Date() }
          : null,
      ),
    );

    const res = await request(app).post("/api/auth/register").send(validSignup);

    expect(res.status).toBe(409);
    expect(res.body.errors.email).toEqual([
      "This email belongs to an account that is being deleted. Log in to keep it instead.",
    ]);
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it("rejects a body that is not valid JSON", async () => {
    const res = await request(app)
      .post("/api/auth/register")
      .set("Content-Type", "application/json")
      .send("{not json");
    expect(res.status).toBe(400);
  });
});

describe("POST /api/auth/login", () => {
  it("signs in with valid credentials (email is case-insensitive)", async () => {
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      passwordHash: await hashPassword("dental2026"),
    });

    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "PRIYA@example.com", password: "dental2026" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user });
    expect(db.user.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: "priya@example.com" } }),
    );
    expect(sessionCookie(res)).toBeDefined();
  });

  it("logging in to a closed account asks first and changes nothing", async () => {
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      deletionRequestedAt: new Date("2026-12-08T10:00:00Z"),
      passwordHash: await hashPassword("dental2026"),
    });

    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "priya@example.com", password: "dental2026" });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      message:
        "Your account is scheduled for deletion on January 7, 2027. Do you want to keep it?",
      code: "account_closing",
      deleteOn: "2027-01-07T10:00:00.000Z",
    });
    // The deletion still stands, and the login isn't recorded as a sign-in.
    expect(db.user.update).not.toHaveBeenCalled();
    expect(db.auditLog.create).not.toHaveBeenCalled();
    // A short session, only for answering the question.
    const { expiresAt } = db.session.create.mock.calls[0][0].data;
    expect(expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(15 * 60_000);
    expect(sessionCookie(res)).toBeDefined();
  });

  it("a wrong password doesn't restore a closed account", async () => {
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      deletionRequestedAt: new Date(),
      passwordHash: await hashPassword("dental2026"),
    });

    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "priya@example.com", password: "wrong-pass1" });

    expect(res.status).toBe(401);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("rejects a wrong password with a generic message", async () => {
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      passwordHash: await hashPassword("dental2026"),
    });

    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "priya@example.com", password: "wrong-pass1" });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: "Invalid email or password." });
    expect(sessionCookie(res)).toBeUndefined();
  });

  it("rejects an unknown email with the same generic message", async () => {
    db.user.findUnique.mockResolvedValue(null);

    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "nobody@example.com", password: "dental2026" });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: "Invalid email or password." });
  });

  it("returns field errors for an empty form", async () => {
    const res = await request(app).post("/api/auth/login").send({});
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.errors)).toEqual(
      expect.arrayContaining(["email", "password"]),
    );
  });
});

describe("POST /api/auth/keep-account", () => {
  const cookie = `${SESSION_COOKIE}=keep-token`;
  const closing = (overrides = {}) =>
    db.session.findUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() + 60_000),
      user: { ...userRow, deletionRequestedAt: new Date(), ...overrides },
    });

  it("cancels the deletion and signs them in", async () => {
    closing();
    const res = await request(app)
      .post("/api/auth/keep-account")
      .set("Cookie", cookie);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user });
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: userRow.id },
      data: { deletionRequestedAt: null },
    });
    const actions = db.auditLog.create.mock.calls.map(([a]) => a.data.action);
    expect(actions).toEqual(["account_restored", "user_login"]);
    // The short session is swapped for a normal one.
    expect(db.session.deleteMany).toHaveBeenCalledWith({
      where: { tokenHash: hashToken("keep-token") },
    });
    const { expiresAt } = db.session.create.mock.calls[0][0].data;
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(24 * 60 * 60_000);
  });

  it("needs the login that asked, still in time", async () => {
    expect((await request(app).post("/api/auth/keep-account")).status).toBe(
      401,
    );
    db.session.findUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() - 1),
      user: { ...userRow, deletionRequestedAt: new Date() },
    });
    expect(
      (await request(app).post("/api/auth/keep-account").set("Cookie", cookie))
        .status,
    ).toBe(401);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("does nothing for an account that isn't closed, or is suspended", async () => {
    closing({ deletionRequestedAt: null });
    expect(
      (await request(app).post("/api/auth/keep-account").set("Cookie", cookie))
        .status,
    ).toBe(401);
    closing({ suspendedAt: new Date() });
    expect(
      (await request(app).post("/api/auth/keep-account").set("Cookie", cookie))
        .status,
    ).toBe(401);
    expect(db.user.update).not.toHaveBeenCalled();
  });
});

describe("GET /api/auth/me and POST /api/auth/logout", () => {
  const cookie = `${SESSION_COOKIE}=token-123`;

  it("returns 401 without a session cookie", async () => {
    const res = await request(app).get("/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("returns the user for a valid session", async () => {
    db.session.findUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() + 60_000),
      user: userRow,
    });

    const res = await request(app).get("/api/auth/me").set("Cookie", cookie);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user });
    expect(db.session.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tokenHash: hashToken("token-123") } }),
    );
  });

  it("rejects an expired session", async () => {
    db.session.findUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() - 1),
      user: userRow,
    });
    const res = await request(app).get("/api/auth/me").set("Cookie", cookie);
    expect(res.status).toBe(401);
  });

  it("logout deletes the session and clears the cookie", async () => {
    const res = await request(app)
      .post("/api/auth/logout")
      .set("Cookie", cookie);

    expect(res.status).toBe(204);
    expect(db.session.deleteMany).toHaveBeenCalledWith({
      where: { tokenHash: hashToken("token-123") },
    });
    expect(sessionCookie(res)).toMatch(/Expires=Thu, 01 Jan 1970/);
  });
});

describe("one login page for every account", () => {
  async function account(role: "user" | "admin" | "super_admin") {
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      role,
      passwordHash: await hashPassword("dental2026"),
    });
  }
  const credentials = { email: "priya@example.com", password: "dental2026" };

  it.each(["admin", "super_admin"] as const)(
    "signs a %s in on the normal login, for 8 hours",
    async (role) => {
      await account(role);
      const res = await request(app).post("/api/auth/login").send(credentials);
      expect(res.status).toBe(200);
      expect(res.body.user.role).toBe(role);
      expect(sessionCookie(res)).toBeDefined();
      const { expiresAt } = db.session.create.mock.calls[0][0].data;
      const hours = (expiresAt.getTime() - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(7.9);
      expect(hours).toBeLessThanOrEqual(8);
    },
  );

  it("keeps the longer session for applicants", async () => {
    await account("user");
    const res = await request(app).post("/api/auth/login").send(credentials);
    expect(res.status).toBe(200);
    const { expiresAt } = db.session.create.mock.calls[0][0].data;
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(24 * 3_600_000);
  });

  it("gives admins the same generic message for wrong passwords", async () => {
    await account("admin");
    const res = await request(app)
      .post("/api/auth/login")
      .send({ ...credentials, password: "wrong-pass1" });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: "Invalid email or password." });
  });

  it("has no separate admin login any more", async () => {
    await account("admin");
    const res = await request(app)
      .post("/api/auth/admin/login")
      .send(credentials);
    expect(res.status).toBe(404);
    expect(sessionCookie(res)).toBeUndefined();
  });
});

describe("POST /api/auth/password", () => {
  const cookie = `${SESSION_COOKIE}=token-123`;
  const change = (body: object) =>
    request(app).post("/api/auth/password").set("Cookie", cookie).send(body);

  beforeEach(async () => {
    db.session.findUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() + 60_000),
      user: userRow,
    });
    db.user.findUnique.mockResolvedValue({
      passwordHash: await hashPassword("dental2026"),
    });
  });

  it("needs a signed-in user", async () => {
    const res = await request(app)
      .post("/api/auth/password")
      .send({ currentPassword: "x" });
    expect(res.status).toBe(401);
  });

  it("changes the password when the current one is right", async () => {
    const res = await change({
      currentPassword: "dental2026",
      newPassword: "newpass2027",
      confirmPassword: "newpass2027",
    });
    expect(res.status).toBe(204);
    const { passwordHash } = db.user.update.mock.calls[0][0].data;
    expect(await verifyPassword("newpass2027", passwordHash)).toBe(true);
  });

  it("refuses a wrong current password, a weak or unconfirmed new one", async () => {
    for (const body of [
      {
        currentPassword: "nope1234",
        newPassword: "newpass2027",
        confirmPassword: "newpass2027",
      },
      {
        currentPassword: "dental2026",
        newPassword: "short1",
        confirmPassword: "short1",
      },
      {
        currentPassword: "dental2026",
        newPassword: "newpass2027",
        confirmPassword: "other2027",
      },
    ]) {
      expect((await change(body)).status).toBe(400);
    }
    expect(db.user.update).not.toHaveBeenCalled();
  });
});

describe("admin sign-ins go in the activity log", () => {
  const logged = () => db.auditLog.create.mock.calls.map(([arg]) => arg.data);

  it("records a successful admin sign-in", async () => {
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      role: "admin",
      passwordHash: await hashPassword("dental2026"),
    });
    await request(app)
      .post("/api/auth/login")
      .send({ email: "priya@example.com", password: "dental2026" });
    expect(logged()).toEqual([
      expect.objectContaining({
        action: "admin_login",
        actorId: "u1",
        actorEmail: "priya@example.com",
        actorRole: "admin",
      }),
    ]);
  });

  it("records a failed sign-in for an unknown email as an applicant failure", async () => {
    db.user.findUnique.mockResolvedValue(null);
    await request(app)
      .post("/api/auth/login")
      .send({ email: "Intruder@Example.com", password: "guess12345" });
    expect(logged()).toEqual([
      expect.objectContaining({
        action: "user_login_failed",
        actorId: null,
        targetEmail: "intruder@example.com",
      }),
    ]);
  });

  it("links a failed admin sign-in to the account when the email has one", async () => {
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      role: "admin",
      passwordHash: await hashPassword("dental2026"),
    });
    await request(app)
      .post("/api/auth/login")
      .send({ email: "priya@example.com", password: "wrong12345" });
    expect(logged()).toEqual([
      expect.objectContaining({
        action: "admin_login_failed",
        targetId: "u1",
        targetName: "Priya Sharma",
        targetEmail: "priya@example.com",
      }),
    ]);
  });
});

describe("applicants' account events go in the activity log", () => {
  const logged = () => db.auditLog.create.mock.calls.map(([arg]) => arg.data);

  it("records a sign-up once the account is made (not before)", async () => {
    db.user.findUnique.mockResolvedValue(null);
    await request(app).post("/api/auth/register").send(validSignup);
    expect(logged()).toEqual([]);

    db.pendingSignup.findUnique.mockResolvedValue({
      id: "p1",
      email: "priya@example.com",
      codeHash: hashResetCode("p1", "482913"),
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    });
    db.pendingSignup.updateMany.mockResolvedValue({ count: 1 });
    db.user.create.mockResolvedValue(userRow);
    await request(app)
      .post("/api/auth/verify-email")
      .set("Cookie", `${SIGNUP_COOKIE}=tok`)
      .send({ code: "482913" });
    expect(logged()).toEqual([
      expect.objectContaining({
        action: "user_registered",
        actorId: "u1",
        actorEmail: "priya@example.com",
        actorRole: "user",
      }),
    ]);
  });

  it("records a sign-in", async () => {
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      passwordHash: await hashPassword("dental2026"),
    });
    await request(app)
      .post("/api/auth/login")
      .send({ email: "priya@example.com", password: "dental2026" });
    expect(logged()).toEqual([
      expect.objectContaining({ action: "user_login", actorId: "u1" }),
    ]);
  });

  it("records a failed sign-in, linked to the account if there is one", async () => {
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      passwordHash: await hashPassword("dental2026"),
    });
    await request(app)
      .post("/api/auth/login")
      .send({ email: "priya@example.com", password: "wrong12345" });
    db.user.findUnique.mockResolvedValue(null);
    await request(app)
      .post("/api/auth/login")
      .send({ email: "Nobody@Example.com", password: "dental2026" });
    expect(logged()).toEqual([
      expect.objectContaining({
        action: "user_login_failed",
        actorId: null,
        targetId: "u1",
        targetEmail: "priya@example.com",
      }),
      expect.objectContaining({
        action: "user_login_failed",
        actorId: null,
        targetId: null,
        targetEmail: "nobody@example.com",
      }),
    ]);
    // Nothing about the password is stored.
    expect(JSON.stringify(logged())).not.toMatch(/wrong12345|dental2026/);
  });

  it("records a sign-out, but not one without a session", async () => {
    db.session.findUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() + 60_000),
      user: userRow,
    });
    await request(app)
      .post("/api/auth/logout")
      .set("Cookie", `${SESSION_COOKIE}=abc`);
    db.session.findUnique.mockResolvedValue(null);
    await request(app)
      .post("/api/auth/logout")
      .set("Cookie", `${SESSION_COOKIE}=expired`);
    await request(app).post("/api/auth/logout");
    expect(logged()).toEqual([
      expect.objectContaining({ action: "logout", actorId: "u1" }),
    ]);
  });

  it("records an applicant's password change", async () => {
    db.session.findUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() + 60_000),
      user: userRow,
    });
    db.user.findUnique.mockResolvedValue({
      passwordHash: await hashPassword("dental2026"),
    });
    const res = await request(app)
      .post("/api/auth/password")
      .set("Cookie", `${SESSION_COOKIE}=abc`)
      .send({
        currentPassword: "dental2026",
        newPassword: "dental2027",
        confirmPassword: "dental2027",
      });
    expect(res.status).toBe(204);
    expect(logged()).toEqual([
      expect.objectContaining({ action: "password_changed", actorId: "u1" }),
    ]);
  });
});

describe("the activity log never blocks sign-in", () => {
  it("still signs the admin in if the log can't be written", async () => {
    db.auditLog.create.mockRejectedValueOnce(new Error("disk full"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      role: "admin",
      passwordHash: await hashPassword("dental2026"),
    });
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "priya@example.com", password: "dental2026" });
    expect(res.status).toBe(200);
    spy.mockRestore();
  });
});

describe("login attempt limits", () => {
  const credentials = { email: "Priya@Example.com", password: "dental2026" };
  /** n failed sign-ins for the email, the newest one `minutesAgo` minutes ago. */
  const failures = (n: number, minutesAgo = 0) =>
    Array.from({ length: n }, (_, i) => ({
      createdAt: new Date(Date.now() - (minutesAgo + i * 0.1) * 60_000),
    }));

  it("locks an email for 5 minutes after 3 failed sign-ins, even with the right password", async () => {
    db.auditLog.findMany.mockResolvedValue(failures(3));
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      role: "admin",
      passwordHash: await hashPassword("dental2026"),
    });
    const res = await request(app).post("/api/auth/login").send(credentials);
    expect(res.status).toBe(429);
    expect(res.body).toEqual({
      message:
        "Too many failed sign-in attempts. Please wait 5 minutes and try again.",
      code: "locked",
    });
    expect(sessionCookie(res)).toBeUndefined();
    // Only the account's role is looked up (to log the lock); the password is never checked.
    expect(db.user.findUnique).toHaveBeenCalledTimes(1);
    expect(db.user.findUnique.mock.calls[0][0].select).toEqual({
      role: true,
      signInLockedAt: true,
    });

    const { where } = db.auditLog.findMany.mock.calls[0][0];
    expect(where.targetEmail).toBe("priya@example.com");
    expect(where.action).toEqual({
      in: ["admin_login_failed", "user_login_failed"],
    });
    // With no recent sign-in, failures from the last 24 hours count.
    const hours = (Date.now() - where.createdAt.gt.getTime()) / 3_600_000;
    expect(hours).toBeCloseTo(24, 1);
    expect(db.auditLog.create.mock.calls[0][0].data.action).toBe(
      "admin_login_locked",
    );
  });

  it("says how many minutes are left", async () => {
    db.auditLog.findMany.mockResolvedValue(failures(5, 3)); // 10-minute lock, 3 minutes in
    const res = await request(app).post("/api/auth/login").send(credentials);
    expect(res.status).toBe(429);
    expect(res.body.message).toBe(
      "Too many failed sign-in attempts. Please wait 7 minutes and try again.",
    );
  });

  it("lets the email try again once the lock has passed", async () => {
    db.auditLog.findMany.mockResolvedValue(failures(3, 6));
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      passwordHash: await hashPassword("dental2026"),
    });
    const res = await request(app).post("/api/auth/login").send(credentials);
    expect(res.status).toBe(200);
  });

  it("only counts failures since the last sign-in or password change", async () => {
    const lastLogin = new Date(Date.now() - 60 * 60_000);
    db.auditLog.findFirst.mockResolvedValue({ createdAt: lastLogin });
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      passwordHash: await hashPassword("dental2026"),
    });
    await request(app).post("/api/auth/login").send(credentials);
    expect(db.auditLog.findFirst.mock.calls[0][0].where).toEqual({
      OR: [
        {
          action: { in: ["admin_login", "user_login", "password_changed"] },
          actorEmail: "priya@example.com",
        },
        {
          action: { in: ["account_unlocked", "password_reset"] },
          targetEmail: "priya@example.com",
        },
      ],
    });
    expect(db.auditLog.findMany.mock.calls[0][0].where.createdAt).toEqual({
      gt: lastLogin,
    });
  });

  it("locks an IP address after 100 failed sign-ins for any emails", async () => {
    db.auditLog.count.mockImplementation(({ where }) =>
      Promise.resolve(where.ip ? 100 : 0),
    );
    const res = await request(app).post("/api/auth/login").send(credentials);
    expect(res.status).toBe(429);
    expect(res.body.message).toContain("15 minutes");
  });

  it("lets admins in below the limits", async () => {
    db.auditLog.findMany.mockResolvedValue(failures(4));
    db.auditLog.count.mockResolvedValue(99);
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      role: "admin",
      passwordHash: await hashPassword("dental2026"),
    });
    const res = await request(app).post("/api/auth/login").send(credentials);
    expect(res.status).toBe(200);
  });

  it("locks applicant accounts the same way, without a staff log entry", async () => {
    db.auditLog.findMany.mockResolvedValue(failures(3));
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      passwordHash: await hashPassword("dental2026"),
    });
    const res = await request(app).post("/api/auth/login").send(credentials);
    expect(res.status).toBe(429);
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });

  const ACCOUNT_LOCKED = {
    message:
      "Your account has been locked after too many failed sign-in attempts. Reset your password to unlock it, or contact support.",
    code: "account_locked",
  };

  it("locks the account on the 9th failure, logs it and emails the owner once", async () => {
    // 8 failures before this attempt, 9 once it has been logged.
    db.auditLog.findMany
      .mockResolvedValueOnce(failures(8))
      .mockResolvedValueOnce(failures(9));
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      passwordHash: await hashPassword("dental2026"),
    });
    const res = await request(app)
      .post("/api/auth/login")
      .send({ ...credentials, password: "wrong2026" });
    expect(res.status).toBe(429);
    expect(res.body).toEqual(ACCOUNT_LOCKED);
    const update = db.user.updateMany.mock.calls[0][0];
    expect(update.where).toEqual({ id: userRow.id, signInLockedAt: null });
    expect(update.data.signInLockedAt).toBeInstanceOf(Date);
    expect(
      db.auditLog.create.mock.calls.map(([arg]) => arg.data.action),
    ).toEqual(["user_login_failed", "account_locked"]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0].to).toBe(userRow.email);
    expect(sendEmail.mock.calls[0][0].subject).toBe(
      "Your DentiVara account has been locked",
    );
  });

  it("doesn't email again if the account was already locked", async () => {
    db.auditLog.findMany
      .mockResolvedValueOnce(failures(8))
      .mockResolvedValueOnce(failures(9));
    db.user.updateMany.mockResolvedValue({ count: 0 });
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      passwordHash: await hashPassword("dental2026"),
    });
    const res = await request(app)
      .post("/api/auth/login")
      .send({ ...credentials, password: "wrong2026" });
    expect(res.status).toBe(429);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("still locks if the email can't be sent", async () => {
    db.auditLog.findMany
      .mockResolvedValueOnce(failures(8))
      .mockResolvedValueOnce(failures(9));
    sendEmail.mockRejectedValue(new Error("SMTP down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      passwordHash: await hashPassword("dental2026"),
    });
    const res = await request(app)
      .post("/api/auth/login")
      .send({ ...credentials, password: "wrong2026" });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("account_locked");
    spy.mockRestore();
  });

  it("keeps a locked account locked, even with the right password and no recent failures", async () => {
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      signInLockedAt: new Date("2026-11-01"),
      passwordHash: await hashPassword("dental2026"),
    });
    const res = await request(app).post("/api/auth/login").send(credentials);
    expect(res.status).toBe(429);
    expect(res.body).toEqual(ACCOUNT_LOCKED);
    expect(sessionCookie(res)).toBeUndefined();
  });

  it("answers an email without an account the same way, without locking anything", async () => {
    db.user.findUnique.mockResolvedValue(null);
    db.auditLog.findMany
      .mockResolvedValueOnce(failures(8))
      .mockResolvedValueOnce(failures(9));
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "nobody@example.com", password: "wrong2026" });
    expect(res.status).toBe(429);
    expect(res.body).toEqual(ACCOUNT_LOCKED);
    expect(db.user.updateMany).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe("suspended accounts", () => {
  it.each([
    ["user", "/api/auth/login"],
    ["admin", "/api/auth/login"],
  ] as const)("can't sign in (%s)", async (role, path) => {
    db.user.findUnique.mockResolvedValue({
      ...userRow,
      role,
      suspendedAt: new Date(),
      passwordHash: await hashPassword("dental2026"),
    });
    const res = await request(app)
      .post(path)
      .send({ email: "priya@example.com", password: "dental2026" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("suspended");
    expect(sessionCookie(res)).toBeUndefined();
  });

  it("lose any session that is still open", async () => {
    db.session.findUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() + 60_000),
      user: { ...userRow, suspendedAt: new Date() },
    });
    const res = await request(app)
      .get("/api/auth/me")
      .set("Cookie", `${SESSION_COOKIE}=token-123`);
    expect(res.status).toBe(401);
  });
});

describe("oversized input (QA report: 10,000-character password)", () => {
  const huge = "a1".repeat(5000);

  it("answers a too-large sign-up with 413 and a message, not a 500", async () => {
    const res = await request(app).post("/api/auth/register").send({
      firstName: "Priya",
      lastName: "Sharma",
      email: "priya@example.com",
      password: huge,
      confirmPassword: huge,
      acceptTerms: true,
    });
    expect(res.status).toBe(413);
    expect(res.body.message).toBe(
      "That's too much text. Please shorten what you entered.",
    );
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it("refuses an over-long login password before checking it", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "priya@example.com", password: "a1".repeat(100) });
    expect(res.status).toBe(400);
    expect(res.body.errors.password).toEqual(["That password is too long."]);
  });
});

describe("busy database (QA report: 5xx when many users act at once)", () => {
  it("answers with a retryable 503 instead of a 500", async () => {
    db.user.findUnique.mockRejectedValueOnce(
      new Error("timeout exceeded when trying to connect"),
    );
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "priya@example.com", password: "Secret123" });
    expect(res.status).toBe(503);
    expect(res.headers["retry-after"]).toBe("5");
    expect(res.body.message).toBe(
      "We're very busy right now. Please wait a few seconds and try again.",
    );
  });

  it("still hides other failures behind a 500", async () => {
    db.user.findUnique.mockRejectedValueOnce(new Error("something else"));
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "priya@example.com", password: "Secret123" });
    expect(res.status).toBe(500);
  });
});
