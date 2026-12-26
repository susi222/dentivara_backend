import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.APP_URL = "https://app.example.com";
});

const db = vi.hoisted(() => ({
  purchase: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    updateMany: vi.fn(),
    update: vi.fn(),
  },
  subscription: { findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
}));
vi.mock("../src/db", () => ({ getPrisma: () => db }));
vi.mock("../src/audit/log", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/audit/log")>()),
  recordActivity: vi.fn(async () => {}),
}));
vi.mock("../src/email/send", () => ({ sendEmail: vi.fn(async () => {}) }));

import { recordActivity } from "../src/audit/log";
import { sendEmail } from "../src/email/send";
import {
  planEndingEmail,
  sendPlanEndingEmails,
  sendRenewalReminders,
} from "../src/payments/reminders";

const NOW = new Date("2027-12-18T12:00:00Z");
const asha = {
  id: "u1",
  email: "asha@clinic.co",
  firstName: "Asha",
  lastName: "Rao",
};
const yearly = {
  id: "p1",
  item: "yearly",
  expiresAt: new Date("2027-12-24T23:59:59.999Z"),
  userId: "u1",
  user: asha,
};

beforeEach(() => {
  vi.clearAllMocks();
  db.purchase.findMany.mockResolvedValue([yearly]);
  db.purchase.findFirst.mockResolvedValue(null);
  db.subscription.findFirst.mockResolvedValue(null);
  db.purchase.updateMany.mockResolvedValue({ count: 1 });
  db.subscription.updateMany.mockResolvedValue({ count: 1 });
});

describe('"Your plan ends in 7 days"', () => {
  it("is sent once, 7 days or less before a plan without auto-renew ends, and logged", async () => {
    expect(await sendPlanEndingEmails(NOW)).toBe(1);
    const where = db.purchase.findMany.mock.calls[0]![0].where;
    expect(where).toMatchObject({
      endedAt: null,
      cancelledAt: null,
      endingRemindedAt: null,
      expiresAt: { gt: NOW, lte: new Date("2027-12-25T12:00:00Z") },
    });
    expect(db.purchase.updateMany).toHaveBeenCalledWith({
      where: { id: "p1", endingRemindedAt: null },
      data: { endingRemindedAt: NOW },
    });
    const email = vi.mocked(sendEmail).mock.calls[0]![0];
    expect(email.to).toBe("asha@clinic.co");
    expect(email.subject).toBe(
      "Your DentiVara Yearly plan ends on December 24, 2027",
    );
    expect(email.text).toContain("https://app.example.com/plan");
    expect(recordActivity).toHaveBeenCalledWith({
      action: "plan_ending_email_sent",
      target: { id: "u1", name: "Asha Rao", email: "asha@clinic.co" },
      detail: "Yearly: ends December 24, 2027",
    });
  });

  it("isn't sent when auto-renew is on, or a later plan takes over", async () => {
    db.subscription.findFirst.mockResolvedValueOnce({ id: "s1" });
    expect(await sendPlanEndingEmails(NOW)).toBe(0);
    db.purchase.findFirst.mockResolvedValueOnce({ id: "p2" });
    expect(await sendPlanEndingEmails(NOW)).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("isn't sent twice when two runs overlap", async () => {
    db.purchase.updateMany.mockResolvedValue({ count: 0 });
    expect(await sendPlanEndingEmails(NOW)).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("is tried again next time if sending fails", async () => {
    vi.mocked(sendEmail).mockRejectedValueOnce(new Error("SMTP down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sendPlanEndingEmails(NOW)).toBe(0);
    expect(db.purchase.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: { endingRemindedAt: null },
    });
    expect(recordActivity).not.toHaveBeenCalled();
  });

  it("can be limited to one person (the test command)", async () => {
    await sendPlanEndingEmails(NOW, { onlyEmail: "Asha@Clinic.co" });
    expect(db.purchase.findMany.mock.calls[0]![0].where.user).toEqual({
      email: { equals: "Asha@Clinic.co", mode: "insensitive" },
      deletionRequestedAt: null,
    });
  });

  it("says the plan moves to Free and nothing more is charged", () => {
    const email = planEndingEmail(
      "a@example.com",
      "",
      "Pro",
      new Date("2027-12-24T23:59:59.999Z"),
    );
    expect(email.text).toContain("Hi there,");
    expect(email.text).toContain("nothing more is charged");
    expect(email.html).toContain("Keep my plan");
  });
});

describe('"Your plan renews soon"', () => {
  it("is logged in Activity, and can be limited to one person", async () => {
    db.subscription.findMany.mockResolvedValue([
      {
        id: "s1",
        plan: "yearly",
        anchorAt: new Date("2026-12-25T00:00:00Z"),
        periodsPaid: 1,
        remindedPeriod: null,
        user: asha,
      },
    ]);
    expect(
      await sendRenewalReminders(NOW, { onlyEmail: "asha@clinic.co" }),
    ).toBe(1);
    expect(db.subscription.findMany.mock.calls[0]![0].where.user).toEqual({
      email: { equals: "asha@clinic.co", mode: "insensitive" },
    });
    expect(recordActivity).toHaveBeenCalledWith({
      action: "renewal_reminder_sent",
      target: { id: "u1", name: "Asha Rao", email: "asha@clinic.co" },
      detail: "Yearly: renews December 25, 2027",
    });
  });
});
