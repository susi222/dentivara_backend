import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { findMany: vi.fn(), update: vi.fn(), delete: vi.fn() },
  session: { deleteMany: vi.fn() },
  passwordResetToken: { deleteMany: vi.fn() },
  emailVerificationCode: { deleteMany: vi.fn() },
  pendingSignup: { deleteMany: vi.fn() },
  savedSchool: { deleteMany: vi.fn() },
  appliedSchool: { deleteMany: vi.fn() },
  interviewPrepProgress: { deleteMany: vi.fn() },
  emailUnsubscribe: { updateMany: vi.fn() },
  auditLog: { deleteMany: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("../src/db", () => ({ getPrisma: () => db }));

import {
  DELETION_GRACE_DAYS,
  deleteClosedAccounts,
  deletionDate,
} from "../src/account/deletion";
import { runCleanup } from "../src/cleanup";

const now = new Date("2026-12-08T10:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  db.$transaction.mockResolvedValue([{ count: 0 }, { count: 0 }]);
  db.user.findMany.mockResolvedValue([]);
  db.passwordResetToken.deleteMany.mockResolvedValue({ count: 0 });
  db.emailVerificationCode.deleteMany.mockResolvedValue({ count: 0 });
});

describe("grace period", () => {
  it("is 30 days", () => {
    expect(DELETION_GRACE_DAYS).toBe(30);
    expect(deletionDate(now)).toEqual(new Date("2027-01-07T10:00:00Z"));
  });

  it("deletes only applicant accounts closed 30 or more days ago", async () => {
    await deleteClosedAccounts(now);
    expect(db.user.findMany).toHaveBeenCalledWith({
      where: {
        role: "user",
        deletionRequestedAt: { lte: new Date("2026-11-08T10:00:00Z") },
      },
      select: { id: true, email: true, role: true },
    });
  });

  it("deletes each one for good, with its name and email erased from the log", async () => {
    db.user.findMany.mockResolvedValue([
      { id: "u1", email: "priya@example.com", role: "user" },
    ]);

    expect(await deleteClosedAccounts(now)).toBe(1);

    expect(db.user.delete).toHaveBeenCalledWith({ where: { id: "u1" } });
    for (const table of [
      db.session,
      db.savedSchool,
      db.appliedSchool,
      db.interviewPrepProgress,
    ]) {
      expect(table.deleteMany).toHaveBeenCalledWith({
        where: { userId: "u1" },
      });
    }
    const email = { equals: "priya@example.com", mode: "insensitive" };
    expect(db.auditLog.updateMany).toHaveBeenCalledWith({
      where: { OR: [{ actorId: "u1" }, { actorEmail: email }] },
      data: { actorName: "Deleted user", actorEmail: null },
    });
    // Why they unsubscribed stays in the counts, without their own words.
    expect(db.emailUnsubscribe.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1" },
      data: { note: null },
    });
    expect(db.$transaction.mock.calls[0][0]).toHaveLength(8);
    // Logged without their name or email, and with no IP (no request).
    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "account_erased",
        actorId: "u1",
        actorName: "Deleted user",
        actorEmail: null,
        ip: null,
      }),
    });
  });
});

describe("daily clean-up", () => {
  it("also deletes closed accounts past their grace period", async () => {
    db.$transaction
      .mockResolvedValueOnce([{ count: 4 }, { count: 2 }])
      .mockResolvedValue([]);
    db.user.findMany
      .mockResolvedValueOnce([
        { id: "u1", email: "a@example.com", role: "user" },
        { id: "u2", email: "b@example.com", role: "user" },
      ])
      .mockResolvedValueOnce([
        { id: "u3", email: "c@example.com", role: "user" },
      ]);
    db.passwordResetToken.deleteMany.mockResolvedValue({ count: 3 });
    db.emailVerificationCode.deleteMany.mockResolvedValue({ count: 5 });
    db.pendingSignup.deleteMany.mockResolvedValue({ count: 2 });
    expect(await runCleanup(now)).toEqual({
      activity: 4,
      sessions: 2,
      resetTokens: 3,
      verifyCodes: 5,
      accounts: 2,
      // 1 old account never verified, and 2 pending sign-ups past their 24 hours.
      unverified: 3,
    });
    expect(db.pendingSignup.deleteMany).toHaveBeenCalledWith({
      where: { expiresAt: { lte: now } },
    });
    // Sign-ups never verified within 7 days are removed; staff and verified users are kept.
    expect(db.user.findMany).toHaveBeenLastCalledWith({
      where: {
        role: "user",
        emailVerifiedAt: null,
        createdAt: { lte: new Date("2026-12-01T10:00:00Z") },
      },
      select: { id: true, email: true, role: true },
    });
    expect(db.user.delete).toHaveBeenCalledWith({ where: { id: "u3" } });
    expect(db.passwordResetToken.deleteMany).toHaveBeenCalledWith({
      where: { expiresAt: { lt: now } },
    });
  });
});
