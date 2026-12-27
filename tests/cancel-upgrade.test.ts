import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.STRIPE_SECRET_KEY = "sk_test_unit";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_unit";
  process.env.APP_URL = "https://app.example.com";
});

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  purchase: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    createMany: vi.fn(),
    updateMany: vi.fn(),
  },
  subscription: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    upsert: vi.fn(),
  },
  order: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  refund: { create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  paymentAttempt: { createMany: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("../src/db", () => ({ getPrisma: () => db }));

const stripeApi = vi.hoisted(() => ({
  checkout: { sessions: { create: vi.fn(), expire: vi.fn() } },
  paymentIntents: { retrieve: vi.fn() },
  subscriptions: { update: vi.fn(), cancel: vi.fn(), create: vi.fn() },
  customers: { update: vi.fn() },
  products: { retrieve: vi.fn() },
  refunds: { create: vi.fn() },
  invoicePayments: { list: vi.fn() },
}));
// Online payments are on unless a test switches them off.
const stripeOn = vi.hoisted(() => ({ value: true }));
vi.mock("../src/payments/stripe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/payments/stripe")>()),
  getStripe: () => (stripeOn.value ? stripeApi : null),
}));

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
import { checkCart } from "../src/payments/orders";
import { fulfilCheckout } from "../src/payments/orders";
import { sendRenewalReminders } from "../src/payments/reminders";
import {
  cancelQuote,
  monthsStarted,
  monthValueCents,
  upgradeCreditCents,
  upgradePriceCents,
  type PlanPurchase,
} from "../src/plans/refunds";

const app = createApp();
const cookie = `${SESSION_COOKIE}=token`;
const NOW = new Date("2027-01-10T10:00:00Z");

const yearly = (startsAt: string, extra: Partial<PlanPurchase> = {}) =>
  ({
    item: "yearly",
    priceCents: 200_00,
    startsAt: new Date(startsAt),
    expiresAt: new Date(
      new Date(startsAt).getTime() + 364 * 24 * 60 * 60 * 1000,
    ),
    paidOnline: true,
    ...extra,
  }) as PlanPurchase;

/** A running plan's purchase row, as the database gives it. */
const row = (
  item: string,
  startsAt: string,
  expiresAt: string,
  extra = {},
) => ({
  id: "p1",
  item,
  priceCents: { monthly: 20_00, yearly: 200_00, pro: 1499_00 }[item],
  startsAt: new Date(startsAt),
  expiresAt: new Date(expiresAt),
  endedAt: null,
  cancelledAt: null,
  source: "stripe",
  orderId: "ord1",
  createdAt: new Date(startsAt),
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  stripeOn.value = true;
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.mocked(getSessionUser).mockResolvedValue({
    termsUpToDate: true,
    emailVerified: true,
    plan: "yearly",
    id: "u1",
    name: "Asha Rao",
    email: "asha@example.com",
    role: "user",
  });
  db.$transaction.mockImplementation(async (fn: unknown) =>
    typeof fn === "function" ? fn(db) : Promise.all(fn as unknown[]),
  );
  db.subscription.findMany.mockResolvedValue([]);
  db.user.findUnique.mockResolvedValue({
    id: "u1",
    firstName: "Asha",
    lastName: "Rao",
    email: "asha@example.com",
    plan: "yearly",
    planExpiresAt: new Date("2027-10-19T23:59:59.999Z"),
    stripeCustomerId: "cus_1",
  });
});

describe("refunds by the month", () => {
  it("counts the months started, a used month of Yearly at the Monthly price", () => {
    expect(monthsStarted(new Date("2026-10-20T09:00:00Z"), NOW)).toBe(3);
    expect(monthsStarted(new Date("2027-01-10T00:00:00Z"), NOW)).toBe(1);
    expect(monthValueCents("yearly")).toBe(20_00);
    expect(monthValueCents("pro")).toBe(124_92);
    expect(monthValueCents("premium")).toBe(233_25);
  });

  it("keeps the months started and refunds the rest; the plan runs to its month's end", () => {
    // Started Oct 20: the 3rd month (Dec 20 – Jan 19) is under way.
    const quote = cancelQuote(yearly("2026-10-20T09:00:00Z"), NOW);
    expect(quote).toEqual({
      refundCents: 140_00,
      monthsCharged: 3,
      fullRefund: false,
      endsAt: new Date("2027-01-19T23:59:59.999Z"),
      offline: false,
    });
  });

  it("refunds in full within 7 days, and nothing for Monthly", () => {
    const recent = cancelQuote(yearly("2027-01-06T09:00:00Z"), NOW);
    expect(recent).toMatchObject({ refundCents: 200_00, fullRefund: true });
    expect(recent.endsAt).toEqual(NOW);
    const monthly = cancelQuote(
      {
        item: "monthly",
        priceCents: 20_00,
        startsAt: new Date("2027-01-01T00:00:00Z"),
        expiresAt: new Date("2027-01-31T23:59:59.999Z"),
        paidOnline: true,
      },
      NOW,
    );
    expect(monthly.refundCents).toBe(0);
    expect(monthly.endsAt).toEqual(new Date("2027-01-31T23:59:59.999Z"));
  });

  it("sends no money back for a plan an admin gave (paid offline)", () => {
    const quote = cancelQuote(
      yearly("2026-10-20T09:00:00Z", { paidOnline: false }),
      NOW,
    );
    expect(quote).toMatchObject({ refundCents: 0, offline: true });
  });

  it("credits an upgrade with the unused months (the whole price for Monthly)", () => {
    // Yearly in its 4th month: $200 − 4 × $20 = $120 off Pro.
    const credit = upgradeCreditCents(yearly("2026-09-20T09:00:00Z"), NOW);
    expect(credit).toBe(120_00);
    expect(upgradePriceCents("pro", credit)).toBe(1379_00);
    expect(
      upgradeCreditCents(
        {
          item: "monthly",
          priceCents: 20_00,
          startsAt: new Date("2026-12-12T00:00:00Z"),
          expiresAt: new Date("2027-01-11T23:59:59.999Z"),
          paidOnline: true,
        },
        NOW,
      ),
    ).toBe(20_00);
  });

  it("allows only upgrades in the cart", () => {
    expect(() => checkCart(["yearly"], "pro")).toThrow("cancel yours first");
    expect(() => checkCart(["pro"], "pro")).toThrow("already have this plan");
    expect(checkCart(["premium"], "pro")[0]!.item).toBe("premium");
    expect(checkCart(["yearly"], "monthly")[0]!.item).toBe("yearly");
  });
});

describe("POST /api/payments/cancel", () => {
  beforeEach(() => {
    db.purchase.findMany.mockResolvedValue([
      row("yearly", "2026-10-20T09:00:00Z", "2027-10-19T23:59:59.999Z"),
    ]);
    db.purchase.updateMany.mockResolvedValue({ count: 1 });
    db.refund.create.mockResolvedValue({ id: "rf1", orderId: "ord1" });
    db.order.findUniqueOrThrow.mockResolvedValue({
      stripePaymentIntentId: "pi_1",
      stripeInvoiceId: null,
    });
    stripeApi.refunds.create.mockResolvedValue({
      id: "re_1",
      status: "succeeded",
    });
  });

  it("stops renewal, ends the plan at its month's end and refunds the rest to the card", async () => {
    db.subscription.findMany.mockResolvedValue([
      { id: "s1", stripeSubscriptionId: "sub_1", plan: "yearly" },
    ]);
    stripeApi.subscriptions.cancel.mockResolvedValue({ status: "canceled" });
    const res = await request(app)
      .post("/api/payments/cancel")
      .set("Cookie", cookie)
      .send({ expectedRefundCents: 140_00 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      plan: "yearly",
      refundCents: 140_00,
      refundStatus: "succeeded",
      endsAt: "2027-01-19T23:59:59.999Z",
    });
    expect(stripeApi.subscriptions.cancel).toHaveBeenCalledWith("sub_1");
    expect(db.purchase.updateMany).toHaveBeenCalledWith({
      where: { id: "p1", cancelledAt: null },
      data: {
        cancelledAt: NOW,
        expiresAt: new Date("2027-01-19T23:59:59.999Z"),
      },
    });
    expect(stripeApi.refunds.create).toHaveBeenCalledWith(
      expect.objectContaining({ payment_intent: "pi_1", amount: 140_00 }),
      { idempotencyKey: "refund-rf1" },
    );
    expect(db.refund.update).toHaveBeenCalledWith({
      where: { id: "rf1" },
      data: { stripeRefundId: "re_1", status: "succeeded" },
    });
    expect(recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "plan_cancelled",
        detail: "Yearly: $140.00 refund sent",
      }),
    );
  });

  it("does nothing when the refund shown has changed", async () => {
    const res = await request(app)
      .post("/api/payments/cancel")
      .set("Cookie", cookie)
      .send({ expectedRefundCents: 160_00 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("refund_changed");
    expect(db.purchase.updateMany).not.toHaveBeenCalled();
    expect(stripeApi.refunds.create).not.toHaveBeenCalled();
  });

  it("refuses a plan that is already cancelled", async () => {
    db.purchase.findMany.mockResolvedValue([
      row("yearly", "2026-10-20T09:00:00Z", "2027-01-19T23:59:59.999Z", {
        cancelledAt: new Date("2027-01-02T00:00:00Z"),
      }),
    ]);
    const res = await request(app)
      .post("/api/payments/cancel")
      .set("Cookie", cookie)
      .send({ expectedRefundCents: 0 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("already_cancelled");
  });

  it("keeps the plan cancelled and marks the refund failed when Stripe refuses it", async () => {
    stripeApi.refunds.create.mockRejectedValue(new Error("charge disputed"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await request(app)
      .post("/api/payments/cancel")
      .set("Cookie", cookie)
      .send({ expectedRefundCents: 140_00 });
    expect(res.body.refundStatus).toBe("failed");
    expect(db.refund.update).toHaveBeenCalledWith({
      where: { id: "rf1" },
      data: { status: "failed", failureMessage: "charge disputed" },
    });
    expect(recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({ action: "refund_failed" }),
    );
  });

  it("finds the payment of a renewing plan through its invoice", async () => {
    db.order.findUniqueOrThrow.mockResolvedValue({
      stripePaymentIntentId: null,
      stripeInvoiceId: "in_1",
    });
    stripeApi.invoicePayments.list.mockResolvedValue({
      data: [{ payment: { payment_intent: "pi_inv" } }],
    });
    await request(app)
      .post("/api/payments/cancel")
      .set("Cookie", cookie)
      .send({ expectedRefundCents: 140_00 });
    expect(stripeApi.refunds.create).toHaveBeenCalledWith(
      expect.objectContaining({ payment_intent: "pi_inv" }),
      expect.anything(),
    );
  });

  it("Monthly: stops the next renewal only, with no refund", async () => {
    db.purchase.findMany.mockResolvedValue([
      row("monthly", "2027-01-01T00:00:00Z", "2027-01-31T23:59:59.999Z"),
    ]);
    db.subscription.findMany.mockResolvedValue([
      { id: "s1", stripeSubscriptionId: "sub_1", plan: "monthly" },
    ]);
    stripeApi.subscriptions.update.mockResolvedValue({ status: "active" });
    const res = await request(app)
      .post("/api/payments/cancel")
      .set("Cookie", cookie)
      .send({ expectedRefundCents: 0 });
    expect(res.body).toMatchObject({ refundCents: 0, refundStatus: null });
    expect(stripeApi.subscriptions.update).toHaveBeenCalledWith("sub_1", {
      cancel_at_period_end: true,
    });
    expect(db.refund.create).not.toHaveBeenCalled();
    expect(stripeApi.refunds.create).not.toHaveBeenCalled();
  });
});

describe("upgrades", () => {
  it("charges the new plan less the credit, and remembers what it replaces", async () => {
    db.purchase.findMany.mockResolvedValue([
      row("yearly", "2026-09-20T09:00:00Z", "2027-09-19T23:59:59.999Z"),
    ]);
    db.order.findMany.mockResolvedValue([]);
    db.order.create.mockResolvedValue({ id: "ord9" });
    stripeApi.checkout.sessions.create.mockResolvedValue({
      id: "cs_9",
      url: "https://checkout.stripe.com/c/cs_9",
    });
    const res = await request(app)
      .post("/api/payments/checkout")
      .set("Cookie", cookie)
      .send({ items: ["pro"] });
    expect(res.status).toBe(200);
    const order = db.order.create.mock.calls[0]![0].data;
    expect(order).toMatchObject({
      totalCents: 1379_00,
      upgradeFromId: "p1",
      creditCents: 120_00,
      renewAfterPaid: false,
    });
    expect(order.items.create[0]).toMatchObject({
      item: "pro",
      priceCents: 1379_00,
      name: "Pro (upgrade from Yearly, $120.00 credit)",
    });
    const session = stripeApi.checkout.sessions.create.mock.calls[0]![0];
    expect(session.mode).toBe("payment");
    expect(session.line_items[0].price_data.unit_amount).toBe(1379_00);
  });

  it("refuses a smaller plan", async () => {
    db.user.findUnique.mockResolvedValue({
      plan: "pro",
      planExpiresAt: new Date("2027-10-19T23:59:59.999Z"),
      stripeCustomerId: null,
    });
    const res = await request(app)
      .post("/api/payments/checkout")
      .set("Cookie", cookie)
      .send({ items: ["yearly"] });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("not_an_upgrade");
    expect(db.order.create).not.toHaveBeenCalled();
  });

  it("once paid, ends the replaced plan and stops its renewal", async () => {
    db.order.findUnique.mockResolvedValue({
      id: "ord9",
      userId: "u1",
      status: "pending",
      totalCents: 1379_00,
      currency: "usd",
      testMode: true,
      upgradeFromId: "p1",
      renewAfterPaid: false,
      items: [{ item: "pro", name: "Pro (upgrade)", priceCents: 1379_00 }],
    });
    db.order.updateMany.mockResolvedValue({ count: 1 });
    db.purchase.updateMany.mockResolvedValue({ count: 1 });
    db.purchase.findMany.mockResolvedValue([]);
    db.purchase.findUnique.mockResolvedValue({ item: "yearly" });
    stripeApi.paymentIntents.retrieve.mockResolvedValue({
      latest_charge: null,
    });
    db.subscription.findMany.mockResolvedValue([
      { id: "s1", stripeSubscriptionId: "sub_old", plan: "yearly" },
    ]);
    stripeApi.subscriptions.cancel.mockResolvedValue({ status: "canceled" });
    const result = await fulfilCheckout(
      {
        id: "cs_9",
        metadata: { orderId: "ord9" },
        payment_status: "paid",
        amount_total: 1379_00,
        currency: "usd",
        payment_intent: "pi_9",
        customer: "cus_1",
      } as never,
      NOW,
    );
    expect(result.result).toBe("given");
    expect(db.purchase.updateMany).toHaveBeenCalledWith({
      where: { id: "p1", userId: "u1", endedAt: null },
      data: { endedAt: NOW },
    });
    expect(stripeApi.subscriptions.cancel).toHaveBeenCalledWith("sub_old");
  });
});

describe("GET /api/plan: cancel and upgrade prices", () => {
  it("shows what cancelling gives back and what each upgrade costs", async () => {
    db.purchase.findMany.mockResolvedValue([
      row("yearly", "2026-09-20T09:00:00Z", "2027-09-19T23:59:59.999Z"),
    ]);
    db.subscription.findFirst.mockResolvedValue(null);
    const res = await request(app).get("/api/plan").set("Cookie", cookie);
    expect(res.body.cancel).toMatchObject({
      refundCents: 120_00,
      monthsCharged: 4,
      endsAt: "2027-01-19T23:59:59.999Z",
    });
    expect(res.body.cancelled).toBe(false);
    expect(res.body.upgrades).toEqual([
      { plan: "pro", creditCents: 120_00, priceCents: 1379_00 },
      { plan: "premium", creditCents: 120_00, priceCents: 2679_00 },
    ]);
  });
});

describe("renewal reminders", () => {
  const sub = (anchorAt: string, extra = {}) => ({
    id: "s1",
    plan: "yearly",
    anchorAt: new Date(anchorAt),
    periodsPaid: 1,
    remindedPeriod: null,
    user: { email: "asha@gmail.com", firstName: "Asha" },
    ...extra,
  });

  it("emails once, 30 days or less before a yearly plan renews", async () => {
    // Renews Jan 30, 2027: 20 days away.
    db.subscription.findMany.mockResolvedValue([sub("2026-01-30T00:00:00Z")]);
    db.subscription.updateMany.mockResolvedValue({ count: 1 });
    expect(await sendRenewalReminders(NOW)).toBe(1);
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "asha@gmail.com",
        subject: "Your DentiVara Yearly plan renews on January 30, 2027",
      }),
    );
    expect(db.subscription.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { remindedPeriod: 1 } }),
    );
  });

  it("skips plans renewing later, and ones already reminded", async () => {
    db.subscription.findMany.mockResolvedValue([
      sub("2026-03-01T00:00:00Z"),
      sub("2026-01-30T00:00:00Z", { remindedPeriod: 1 }),
    ]);
    expect(await sendRenewalReminders(NOW)).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe("the optional emails choice", () => {
  it("is off until switched on, and can be switched off again", async () => {
    db.user.findUnique.mockResolvedValue({ marketingEmails: false });
    const got = await request(app)
      .get("/api/account/emails")
      .set("Cookie", cookie);
    expect(got.body).toEqual({ marketingEmails: false });
    const put = await request(app)
      .put("/api/account/emails")
      .set("Cookie", cookie)
      .send({ marketingEmails: true });
    expect(put.body).toEqual({ marketingEmails: true });
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { marketingEmails: true, marketingEmailsAt: NOW },
    });
  });
});

describe("cancelling: the other cases, start to finish", () => {
  beforeEach(() => {
    db.purchase.updateMany.mockResolvedValue({ count: 1 });
    db.refund.create.mockResolvedValue({ id: "rf1", orderId: "ord1" });
    db.order.findUniqueOrThrow.mockResolvedValue({
      stripePaymentIntentId: "pi_1",
      stripeInvoiceId: null,
    });
    stripeApi.refunds.create.mockResolvedValue({
      id: "re_1",
      status: "succeeded",
    });
  });
  const cancel = (expectedRefundCents: number) =>
    request(app)
      .post("/api/payments/cancel")
      .set("Cookie", cookie)
      .send({ expectedRefundCents });

  it("within 7 days: the full price back, and the plan ends at once", async () => {
    db.purchase.findMany.mockResolvedValue([
      row("yearly", "2027-01-07T09:00:00Z", "2028-01-06T23:59:59.999Z"),
    ]);
    const res = await cancel(200_00);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      refundCents: 200_00,
      fullRefund: true,
      refundStatus: "succeeded",
      endsAt: NOW.toISOString(),
    });
    expect(db.purchase.updateMany).toHaveBeenCalledWith({
      where: { id: "p1", cancelledAt: null },
      data: { cancelledAt: NOW, endedAt: NOW },
    });
    expect(stripeApi.refunds.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 200_00 }),
      { idempotencyKey: "refund-rf1" },
    );
  });

  it("a plan given by an admin: cancelled, but no money is sent", async () => {
    db.purchase.findMany.mockResolvedValue([
      row("yearly", "2026-10-20T09:00:00Z", "2027-10-19T23:59:59.999Z", {
        source: "admin",
        orderId: null,
      }),
    ]);
    const res = await cancel(0);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ refundCents: 0, refundStatus: null });
    expect(db.refund.create).not.toHaveBeenCalled();
    expect(stripeApi.refunds.create).not.toHaveBeenCalled();
  });

  it("no paid plan: nothing to cancel", async () => {
    db.purchase.findMany.mockResolvedValue([]);
    const res = await cancel(0);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("no_plan");
  });

  it("pressed twice at once: the second one changes nothing", async () => {
    db.purchase.findMany.mockResolvedValue([
      row("yearly", "2026-10-20T09:00:00Z", "2027-10-19T23:59:59.999Z"),
    ]);
    db.purchase.updateMany.mockResolvedValue({ count: 0 });
    const res = await cancel(140_00);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("already_cancelled");
    expect(db.refund.create).not.toHaveBeenCalled();
    expect(stripeApi.refunds.create).not.toHaveBeenCalled();
  });

  it("online payments switched off: a refund can't be sent, so nothing changes", async () => {
    stripeOn.value = false;
    db.purchase.findMany.mockResolvedValue([
      row("yearly", "2026-10-20T09:00:00Z", "2027-10-19T23:59:59.999Z"),
    ]);
    const res = await cancel(140_00);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("payments_off");
    expect(db.purchase.updateMany).not.toHaveBeenCalled();
  });

  it("a refund Stripe is still sending shows as on its way", async () => {
    db.purchase.findMany.mockResolvedValue([
      row("yearly", "2026-10-20T09:00:00Z", "2027-10-19T23:59:59.999Z"),
    ]);
    stripeApi.refunds.create.mockResolvedValue({
      id: "re_2",
      status: "pending",
    });
    const res = await cancel(140_00);
    expect(res.body.refundStatus).toBe("pending");
    expect(db.refund.update).toHaveBeenCalledWith({
      where: { id: "rf1" },
      data: { stripeRefundId: "re_2", status: "pending" },
    });
  });
});

describe("upgrading a cancelled plan", () => {
  it("gets no credit: its unused months were already refunded", async () => {
    db.purchase.findMany.mockResolvedValue([
      row("yearly", "2026-09-20T09:00:00Z", "2027-01-19T23:59:59.999Z", {
        cancelledAt: new Date("2027-01-05T00:00:00Z"),
      }),
    ]);
    db.subscription.findFirst.mockResolvedValue(null);
    const res = await request(app).get("/api/plan").set("Cookie", cookie);
    expect(res.body.cancelled).toBe(true);
    expect(res.body.upgrades).toEqual([
      { plan: "pro", creditCents: 0, priceCents: 1499_00 },
      { plan: "premium", creditCents: 0, priceCents: 2799_00 },
    ]);
  });
});
