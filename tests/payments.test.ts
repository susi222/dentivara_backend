import request from "supertest";
import Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Test keys, set before the app reads its settings.
vi.hoisted(() => {
  process.env.STRIPE_SECRET_KEY = "sk_test_unit";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_unit";
  process.env.APP_URL = "https://app.example.com";
});

// A small in-memory stand-in for the database tables the payment code uses.
const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  purchase: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    createMany: vi.fn(),
    create: vi.fn(),
  },
  subscription: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    upsert: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  order: {
    count: vi.fn(),
    findMany: vi.fn(),
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    upsert: vi.fn(),
  },
  paymentAttempt: { createMany: vi.fn(), create: vi.fn() },
  stripeEvent: { findUnique: vi.fn(), createMany: vi.fn(), update: vi.fn() },
  $transaction: vi.fn(),
  $executeRaw: vi.fn(),
}));
vi.mock("../src/db", () => ({ getPrisma: () => db }));

// Stripe's API, faked; the webhook signatures are real (Stripe's own code checks them).
const stripeApi = vi.hoisted(() => ({
  checkout: {
    sessions: { create: vi.fn(), expire: vi.fn(), retrieve: vi.fn() },
  },
  paymentIntents: { retrieve: vi.fn() },
  subscriptions: { update: vi.fn(), create: vi.fn() },
  customers: { create: vi.fn(), update: vi.fn() },
  products: { retrieve: vi.fn(), create: vi.fn() },
  setupIntents: { retrieve: vi.fn() },
}));
vi.mock("../src/payments/stripe", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/payments/stripe")>();
  const { default: StripeClass } = await import("stripe");
  const webhooks = new StripeClass("sk_test_unit").webhooks;
  return { ...real, getStripe: () => ({ ...stripeApi, webhooks }) };
});

vi.mock("../src/auth/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/auth/session")>()),
  getSessionUser: vi.fn(),
}));
vi.mock("../src/audit/log", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/audit/log")>()),
  recordActivity: vi.fn(async () => {}),
}));

import { createApp } from "../src/app";
import { recordActivity } from "../src/audit/log";
import { getSessionUser, SESSION_COOKIE } from "../src/auth/session";
import { checkCart, CheckoutError } from "../src/payments/orders";

const app = createApp();
const cookie = `${SESSION_COOKIE}=token`;
const signer = new Stripe("sk_test_unit").webhooks;
const NOW = new Date("2027-01-10T10:00:00Z");

function signedIn(role = "user") {
  vi.mocked(getSessionUser).mockResolvedValue({
    termsUpToDate: true,
    emailVerified: true,
    plan: "free",
    id: "u1",
    name: "Asha Rao",
    email: "asha@example.com",
    role: role as "user",
  });
}

/** Posts a Stripe message to the webhook, signed like Stripe signs it. */
function sendEvent(
  type: string,
  object: Record<string, unknown>,
  id = "evt_1",
  secret = "whsec_unit",
) {
  const payload = JSON.stringify({
    id,
    object: "event",
    type,
    data: { object },
  });
  return request(app)
    .post("/api/payments/webhook")
    .set("Content-Type", "application/json")
    .set(
      "Stripe-Signature",
      signer.generateTestHeaderString({ payload, secret }),
    )
    .send(payload);
}

const pendingOrder = {
  id: "ord1",
  userId: "u1",
  status: "pending",
  totalCents: 169_900,
  currency: "usd",
  testMode: true,
  items: [
    { item: "pro", name: "Pro", priceCents: 149_900 },
    {
      item: "mock_interview",
      name: "Mock interview and review (90 min)",
      priceCents: 20_000,
    },
  ],
};

const paidSession = {
  id: "cs_1",
  object: "checkout.session",
  status: "complete",
  payment_status: "paid",
  amount_total: 169_900,
  currency: "usd",
  payment_intent: "pi_1",
  client_reference_id: "ord1",
  metadata: { orderId: "ord1" },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  signedIn();
  db.$transaction.mockImplementation(async (arg: unknown) =>
    typeof arg === "function" ? arg(db) : Promise.all(arg as unknown[]),
  );
  db.order.count.mockResolvedValue(0);
  db.user.findUnique.mockResolvedValue({
    plan: "free",
    planExpiresAt: null,
    id: "u1",
    firstName: "Asha",
    lastName: "Rao",
    email: "asha@example.com",
  });
  db.order.findMany.mockResolvedValue([]);
  db.order.create.mockResolvedValue({ id: "ord1" });
  db.order.update.mockResolvedValue({});
  db.order.updateMany.mockResolvedValue({ count: 1 });
  db.purchase.createMany.mockResolvedValue({ count: 2 });
  db.purchase.findMany.mockResolvedValue([]);
  db.paymentAttempt.createMany.mockResolvedValue({ count: 1 });
  db.stripeEvent.findUnique.mockResolvedValue(null);
  db.stripeEvent.createMany.mockResolvedValue({ count: 1 });
  db.stripeEvent.update.mockResolvedValue({});
  db.user.updateMany.mockResolvedValue({ count: 1 });
  db.subscription.findMany.mockResolvedValue([]);
  db.subscription.findFirst.mockResolvedValue(null);
  db.subscription.findUnique.mockResolvedValue(null);
  db.subscription.upsert.mockResolvedValue({ id: "sub1" });
  db.subscription.update.mockResolvedValue({});
  db.subscription.updateMany.mockResolvedValue({ count: 1 });
  db.order.upsert.mockResolvedValue({ id: "ord9" });
  db.purchase.create.mockResolvedValue({});
  db.paymentAttempt.create.mockResolvedValue({});
  stripeApi.checkout.sessions.create.mockResolvedValue({
    id: "cs_1",
    url: "https://checkout.stripe.com/c/pay/cs_1",
  });
  stripeApi.paymentIntents.retrieve.mockResolvedValue({
    id: "pi_1",
    latest_charge: {
      payment_method_details: { card: { brand: "visa", last4: "4242" } },
    },
  });
});

describe("the cart rules", () => {
  it("allows one plan and any single services", () => {
    expect(checkCart(["pro", "mock_interview"], "free")).toEqual([
      { item: "pro", name: "Pro", priceCents: 149_900 },
      {
        item: "mock_interview",
        name: "Mock interview and review (90 min)",
        priceCents: 20_000,
      },
    ]);
    expect(checkCart(["documents"], "premium")).toHaveLength(1);
  });

  it("refuses two plans, repeats, and a smaller plan while a paid plan runs", () => {
    expect(() => checkCart(["pro", "premium"], "free")).toThrow(
      "one plan at a time",
    );
    expect(() => checkCart(["documents", "documents"], "free")).toThrow(
      CheckoutError,
    );
    // No downgrades: the plan is cancelled first.
    expect(() => checkCart(["yearly"], "pro")).toThrow("cancel yours first");
  });
});

describe("GET /api/payments/config", () => {
  it("says payments are on, in test mode", async () => {
    const res = await request(app)
      .get("/api/payments/config")
      .set("Cookie", cookie);
    expect(res.body).toEqual({ enabled: true, testMode: true });
  });
});

describe("POST /api/payments/checkout", () => {
  it("saves the order at today's prices and opens Stripe's payment page", async () => {
    db.order.findMany.mockResolvedValue([
      { id: "old", stripeSessionId: "cs_old" },
    ]);
    const res = await request(app)
      .post("/api/payments/checkout")
      .set("Cookie", cookie)
      .send({ items: ["pro", "mock_interview"] });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      orderId: "ord1",
      url: "https://checkout.stripe.com/c/pay/cs_1",
    });
    // The earlier unpaid page is closed, so it can't be paid as well.
    expect(stripeApi.checkout.sessions.expire).toHaveBeenCalledWith("cs_old");
    expect(db.order.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "u1",
          email: "asha@example.com",
          totalCents: 169_900,
          testMode: true,
        }),
      }),
    );
    const [params, options] = stripeApi.checkout.sessions.create.mock.calls[0];
    expect(params).toMatchObject({
      // Pro doesn't renew unless asked: a one-time payment.
      mode: "payment",
      customer_creation: "always",
      // Stripe shows the price in the payer's own currency (rupees in India).
      adaptive_pricing: { enabled: true },
      customer_email: "asha@example.com",
      metadata: { orderId: "ord1" },
      payment_intent_data: { metadata: { orderId: "ord1" } },
      success_url: "https://app.example.com/plan?order=ord1&paid=1",
      cancel_url: "https://app.example.com/plan?order=ord1&cancelled=1",
      line_items: [
        { quantity: 1, price_data: { currency: "usd", unit_amount: 149_900 } },
        { quantity: 1, price_data: { currency: "usd", unit_amount: 20_000 } },
      ],
    });
    // Stripe's page asks them to wait there until DentiVara opens again.
    expect(params.custom_text.submit.message).toMatch(
      /don't close this page or press Back/,
    );
    // Stripe's page closes after 31 minutes.
    expect(params.expires_at).toBe(NOW.getTime() / 1000 + 31 * 60);
    expect(options).toEqual({ idempotencyKey: "checkout-ord1" });
    expect(db.order.update).toHaveBeenCalledWith({
      where: { id: "ord1" },
      data: { stripeSessionId: "cs_1" },
    });
  });

  it("refuses a smaller plan while a paid plan is running", async () => {
    db.user.findUnique.mockResolvedValue({
      plan: "pro",
      planExpiresAt: new Date("2027-02-01"),
    });
    const res = await request(app)
      .post("/api/payments/checkout")
      .set("Cookie", cookie)
      .send({ items: ["yearly"] });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("not_an_upgrade");
    expect(db.order.create).not.toHaveBeenCalled();
  });

  it("refuses unknown items, an empty cart and admin accounts", async () => {
    for (const items of [["gold"], []]) {
      const res = await request(app)
        .post("/api/payments/checkout")
        .set("Cookie", cookie)
        .send({ items });
      expect(res.status).toBe(400);
    }
    signedIn("admin");
    const res = await request(app)
      .post("/api/payments/checkout")
      .set("Cookie", cookie)
      .send({ items: ["documents"] });
    expect(res.status).toBe(403);
    expect(db.order.create).not.toHaveBeenCalled();
  });

  it("leaves no order behind if Stripe can't open the page", async () => {
    stripeApi.checkout.sessions.create.mockRejectedValue(new Error("down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await request(app)
      .post("/api/payments/checkout")
      .set("Cookie", cookie)
      .send({ items: ["documents"] });
    expect(res.status).toBe(500);
    // The order is saved in the checkout's transaction, so the error undoes it.
    expect(db.$transaction).toHaveBeenCalled();
    expect(db.order.update).not.toHaveBeenCalled();
  });

  it("limits how many payment pages one account opens (card testing)", async () => {
    // 5 in the last 10 minutes already.
    db.order.count.mockResolvedValueOnce(5);
    const res = await request(app)
      .post("/api/payments/checkout")
      .set("Cookie", cookie)
      .send({ items: ["documents"] });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("too_many_checkouts");
    expect(res.body.error).toMatch(/wait 10 minutes/);
    expect(db.order.create).not.toHaveBeenCalled();
    expect(stripeApi.checkout.sessions.create).not.toHaveBeenCalled();
    // Counted for this account only.
    expect(db.order.count.mock.calls[0]![0].where.userId).toBe("u1");
  });

  it("takes one checkout at a time per user, so two tabs can't both open a payment page", async () => {
    await request(app)
      .post("/api/payments/checkout")
      .set("Cookie", cookie)
      .send({ items: ["documents"] });
    const lock = db.$executeRaw.mock.calls[0]!;
    expect(String(lock[0])).toContain("pg_advisory_xact_lock");
    expect(lock.slice(1)).toEqual(["checkout:u1"]);
  });

  it("needs a signed-in user", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(null);
    const res = await request(app)
      .post("/api/payments/checkout")
      .send({ items: ["documents"] });
    expect(res.status).toBe(401);
  });
});

describe("POST /api/payments/webhook", () => {
  it("refuses a message that isn't signed by Stripe", async () => {
    const res = await sendEvent(
      "checkout.session.completed",
      paidSession,
      "evt_1",
      "whsec_wrong",
    );
    expect(res.status).toBe(400);
    expect(db.order.findUnique).not.toHaveBeenCalled();
  });

  it("gives the plan and services once the payment is made", async () => {
    db.order.findUnique.mockResolvedValue(pendingOrder);
    const res = await sendEvent("checkout.session.completed", paidSession);

    expect(res.status).toBe(200);
    expect(db.order.updateMany).toHaveBeenCalledWith({
      where: { id: "ord1", status: { in: ["pending", "expired"] } },
      data: {
        status: "paid",
        paidAt: NOW,
        fulfilledAt: NOW,
        stripePaymentIntentId: "pi_1",
      },
    });
    const { data, skipDuplicates } = db.purchase.createMany.mock.calls[0][0];
    expect(skipDuplicates).toBe(true);
    expect(data).toEqual([
      expect.objectContaining({
        userId: "u1",
        item: "pro",
        priceCents: 149_900,
        source: "stripe",
        orderId: "ord1",
        // 12 months: to the end of the day before the same date next year.
        expiresAt: new Date("2028-01-09T23:59:59.999Z"),
      }),
      // A single service is used within a month.
      expect.objectContaining({
        item: "mock_interview",
        expiresAt: new Date("2027-02-09T23:59:59.999Z"),
      }),
    ]);
    expect(db.paymentAttempt.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          status: "succeeded",
          amountCents: 169_900,
          stripeEventId: "paid:ord1",
          cardBrand: "visa",
          cardLast4: "4242",
        }),
      ],
      skipDuplicates: true,
    });
    // The user's plan is set from their purchases.
    expect(db.user.update).toHaveBeenCalled();
    expect(recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "payment_succeeded",
        detail: "Pro, Mock interview and review (90 min): $1,699.00 (test)",
      }),
    );
    expect(db.stripeEvent.update).toHaveBeenCalledWith({
      where: { id: "evt_1" },
      data: { processedAt: NOW, error: null },
    });
  });

  it("handles a repeated message only once", async () => {
    db.stripeEvent.findUnique.mockResolvedValue({ processedAt: NOW });
    const res = await sendEvent("checkout.session.completed", paidSession);
    expect(res.body).toEqual({ received: true, duplicate: true });
    expect(db.order.findUnique).not.toHaveBeenCalled();
  });

  it("gives nothing twice when the order was already given another way", async () => {
    db.order.findUnique.mockResolvedValue(pendingOrder);
    db.order.updateMany.mockResolvedValue({ count: 0 });
    await sendEvent("checkout.session.completed", paidSession);
    expect(db.purchase.createMany).not.toHaveBeenCalled();
    expect(recordActivity).not.toHaveBeenCalled();
  });

  it("sets an order aside when the amount paid doesn't match", async () => {
    db.order.findUnique.mockResolvedValue(pendingOrder);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await sendEvent("checkout.session.completed", {
      ...paidSession,
      amount_total: 100,
    });
    expect(db.order.update).toHaveBeenCalledWith({
      where: { id: "ord1" },
      data: { status: "review", stripePaymentIntentId: "pi_1" },
    });
    expect(db.purchase.createMany).not.toHaveBeenCalled();
  });

  it("gives nothing while the payment is still unpaid", async () => {
    db.order.findUnique.mockResolvedValue(pendingOrder);
    await sendEvent("checkout.session.completed", {
      ...paidSession,
      payment_status: "unpaid",
    });
    expect(db.order.updateMany).not.toHaveBeenCalled();
  });

  it("keeps every failed card payment, with the reason", async () => {
    db.order.findUnique.mockResolvedValue({ id: "ord1", userId: "u1" });
    await sendEvent(
      "payment_intent.payment_failed",
      {
        id: "pi_1",
        object: "payment_intent",
        amount: 169_900,
        metadata: { orderId: "ord1" },
        last_payment_error: {
          code: "card_declined",
          decline_code: "insufficient_funds",
          message: "Your card has insufficient funds.",
          payment_method: { card: { brand: "visa", last4: "9995" } },
        },
      },
      "evt_fail",
    );
    expect(db.paymentAttempt.createMany).toHaveBeenCalledWith({
      data: [
        {
          orderId: "ord1",
          status: "failed",
          amountCents: 169_900,
          failureCode: "insufficient_funds",
          failureMessage: "Your card has insufficient funds.",
          cardBrand: "visa",
          cardLast4: "9995",
          stripePaymentIntentId: "pi_1",
          stripeEventId: "evt_fail",
        },
      ],
      skipDuplicates: true,
    });
    expect(recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "payment_failed",
        detail: "insufficient funds",
      }),
    );
  });

  it("closes an order whose payment page timed out", async () => {
    db.order.findUnique.mockResolvedValue({
      id: "ord1",
      status: "pending",
      totalCents: 169_900,
    });
    await sendEvent(
      "checkout.session.expired",
      { ...paidSession, status: "expired", payment_status: "unpaid" },
      "evt_exp",
    );
    expect(db.order.updateMany).toHaveBeenCalledWith({
      where: { id: "ord1", status: "pending" },
      data: { status: "expired" },
    });
    expect(db.paymentAttempt.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({ status: "expired" })],
      }),
    );
  });

  it("answers 500 so Stripe tries again when something breaks", async () => {
    db.order.findUnique.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await sendEvent("checkout.session.completed", paidSession);
    expect(res.status).toBe(500);
    expect(db.stripeEvent.update).toHaveBeenCalledWith({
      where: { id: "evt_1" },
      data: { error: "db down" },
    });
  });
});

describe("GET /api/payments/orders/:id", () => {
  const shown = {
    id: "ord1",
    status: "pending",
    totalCents: 169_900,
    testMode: true,
    stripeSessionId: "cs_1",
    paidAt: null,
    items: pendingOrder.items,
  };

  it("checks with Stripe and gives the plan if the payment's message is late", async () => {
    db.order.findFirst
      .mockResolvedValueOnce(shown)
      .mockResolvedValueOnce({ ...shown, status: "paid", paidAt: NOW });
    db.order.findUnique.mockResolvedValue(pendingOrder);
    stripeApi.checkout.sessions.retrieve.mockResolvedValue(paidSession);

    const res = await request(app)
      .get("/api/payments/orders/ord1")
      .set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("paid");
    expect(res.body).not.toHaveProperty("stripeSessionId");
    expect(db.purchase.createMany).toHaveBeenCalled();
    expect(recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({ action: "payment_succeeded" }),
    );
  });

  it("shows only the user's own orders", async () => {
    db.order.findFirst.mockResolvedValue(null);
    const res = await request(app)
      .get("/api/payments/orders/someone-else")
      .set("Cookie", cookie);
    expect(res.status).toBe(404);
    expect(db.order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "someone-else", userId: "u1" },
      }),
    );
  });
});

describe("plans that renew automatically", () => {
  it("doesn't renew Monthly unless asked (QA bug 36)", async () => {
    const res = await request(app)
      .post("/api/payments/checkout")
      .set("Cookie", cookie)
      .send({ items: ["monthly"] });
    expect(res.status).toBe(200);
    const [params] = stripeApi.checkout.sessions.create.mock.calls[0];
    expect(params.mode).toBe("payment");
    expect(params.line_items[0].price_data).not.toHaveProperty("recurring");
  });

  it("renews Monthly when asked: Stripe charges the card every month", async () => {
    const res = await request(app)
      .post("/api/payments/checkout")
      .set("Cookie", cookie)
      .send({ items: ["monthly", "documents"], renew: true });
    expect(res.status).toBe(200);
    const [params] = stripeApi.checkout.sessions.create.mock.calls[0];
    expect(params).toMatchObject({
      mode: "subscription",
      subscription_data: {
        metadata: { orderId: "ord1", userId: "u1", plan: "monthly" },
      },
      line_items: [
        {
          price_data: { unit_amount: 20_00, recurring: { interval: "month" } },
        },
        { price_data: { unit_amount: 200_00 } },
      ],
    });
    // The service is charged once.
    expect(params.line_items[1].price_data).not.toHaveProperty("recurring");
    expect(params).not.toHaveProperty("payment_intent_data");
  });

  it("doesn't renew Yearly unless asked, and renews it every year when asked", async () => {
    await request(app)
      .post("/api/payments/checkout")
      .set("Cookie", cookie)
      .send({ items: ["yearly"] });
    expect(stripeApi.checkout.sessions.create.mock.calls[0][0].mode).toBe(
      "payment",
    );
    await request(app)
      .post("/api/payments/checkout")
      .set("Cookie", cookie)
      .send({ items: ["yearly"], renew: true });
    const [params] = stripeApi.checkout.sessions.create.mock.calls[1];
    expect(params.mode).toBe("subscription");
    expect(params.line_items[0].price_data.recurring).toEqual({
      interval: "year",
    });
    // Monthly with renewal switched off: a one-time payment.
    await request(app)
      .post("/api/payments/checkout")
      .set("Cookie", cookie)
      .send({ items: ["monthly"], renew: false });
    expect(stripeApi.checkout.sessions.create.mock.calls[2][0].mode).toBe(
      "payment",
    );
  });

  it("remembers the renewing plan when its first payment is made", async () => {
    db.order.findUnique.mockResolvedValue({
      ...pendingOrder,
      totalCents: 20_00,
      items: [{ item: "monthly", name: "Monthly", priceCents: 20_00 }],
    });
    await sendEvent("checkout.session.completed", {
      ...paidSession,
      mode: "subscription",
      amount_total: 20_00,
      payment_intent: null,
      customer: "cus_1",
      subscription: "sub_stripe_1",
      invoice: "in_1",
    });
    expect(db.subscription.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stripeSubscriptionId: "sub_stripe_1" },
        create: expect.objectContaining({
          userId: "u1",
          plan: "monthly",
          renews: true,
          anchorAt: NOW,
          periodsPaid: 1,
        }),
      }),
    );
    expect(db.order.update).toHaveBeenCalledWith({
      where: { id: "ord1" },
      data: { subscriptionId: "sub1", stripeInvoiceId: "in_1" },
    });
    expect(db.user.updateMany).toHaveBeenCalledWith({
      where: { id: "u1", stripeCustomerId: null },
      data: { stripeCustomerId: "cus_1" },
    });
    // The first month: to the day before the same date next month.
    expect(db.purchase.createMany.mock.calls[0][0].data[0]).toMatchObject({
      item: "monthly",
      expiresAt: new Date("2027-02-09T23:59:59.999Z"),
    });
  });

  const renewing = {
    id: "sub1",
    userId: "u1",
    plan: "monthly",
    stripeSubscriptionId: "sub_stripe_1",
    status: "active",
    renews: true,
    anchorAt: new Date("2027-01-10T10:00:00Z"),
    periodsPaid: 1,
  };
  const renewalInvoice = {
    id: "in_2",
    object: "invoice",
    billing_reason: "subscription_cycle",
    amount_paid: 20_00,
    amount_due: 20_00,
    currency: "usd",
    parent: {
      type: "subscription_details",
      subscription_details: { subscription: "sub_stripe_1", metadata: {} },
    },
  };

  it("adds the next month when Stripe charges a renewal", async () => {
    db.subscription.findUnique.mockResolvedValue(renewing);
    db.order.create.mockResolvedValue({ id: "ord2" });
    const res = await sendEvent("invoice.paid", renewalInvoice, "evt_renew");
    expect(res.status).toBe(200);
    // Counted once, from the first month.
    expect(db.subscription.updateMany).toHaveBeenCalledWith({
      where: { id: "sub1", periodsPaid: 1 },
      data: { periodsPaid: 2, status: "active" },
    });
    expect(db.order.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: "renewal",
          status: "paid",
          totalCents: 20_00,
          stripeInvoiceId: "in_2",
          subscriptionId: "sub1",
        }),
      }),
    );
    // Feb 10 to Mar 9: straight after the first month, to the day before the same date.
    expect(db.purchase.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        item: "monthly",
        startsAt: new Date("2027-02-10T00:00:00Z"),
        expiresAt: new Date("2027-03-09T23:59:59.999Z"),
        orderId: "ord2",
      }),
    });
    expect(recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "payment_succeeded",
        detail: "Monthly renewed: $20.00 (test)",
      }),
    );
  });

  it("adds a renewal only once", async () => {
    db.subscription.findUnique.mockResolvedValue(renewing);
    db.subscription.updateMany.mockResolvedValue({ count: 0 });
    await sendEvent("invoice.paid", renewalInvoice, "evt_renew2");
    expect(db.order.create).not.toHaveBeenCalled();
    expect(db.purchase.create).not.toHaveBeenCalled();
  });

  it("leaves the first payment to checkout, and a $0 trial invoice alone", async () => {
    db.subscription.findUnique.mockResolvedValue(renewing);
    await sendEvent("invoice.paid", {
      ...renewalInvoice,
      billing_reason: "subscription_create",
    });
    await sendEvent(
      "invoice.paid",
      { ...renewalInvoice, amount_paid: 0 },
      "evt_zero",
    );
    expect(db.order.create).not.toHaveBeenCalled();
  });

  it("keeps a failed renewal payment", async () => {
    db.subscription.findUnique.mockResolvedValue(renewing);
    await sendEvent("invoice.payment_failed", renewalInvoice, "evt_rfail");
    expect(db.order.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { stripeInvoiceId: "in_2" } }),
    );
    expect(db.paymentAttempt.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          orderId: "ord9",
          status: "failed",
          failureCode: "renewal_payment_failed",
          stripeEventId: "evt_rfail",
        }),
      ],
      skipDuplicates: true,
    });
    expect(recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "payment_failed",
        detail: "renewal payment failed",
      }),
    );
  });

  it("follows Stripe when renewal is switched off there, or the plan ends", async () => {
    db.subscription.findUnique.mockResolvedValue({ id: "sub1", userId: "u1" });
    await sendEvent(
      "customer.subscription.updated",
      {
        id: "sub_stripe_1",
        object: "subscription",
        status: "active",
        cancel_at_period_end: true,
      },
      "evt_sub",
    );
    expect(db.subscription.update).toHaveBeenCalledWith({
      where: { id: "sub1" },
      data: { status: "active", renews: false },
    });
    await sendEvent(
      "customer.subscription.deleted",
      {
        id: "sub_stripe_1",
        object: "subscription",
        status: "canceled",
        cancel_at_period_end: false,
      },
      "evt_sub2",
    );
    expect(db.subscription.update).toHaveBeenLastCalledWith({
      where: { id: "sub1" },
      data: { status: "canceled", renews: false },
    });
    // The user's plan is set again (the extra days go once it no longer renews).
    expect(db.user.update).toHaveBeenCalled();
  });

  const onMonthly = () => {
    db.user.findUnique.mockResolvedValue({
      plan: "monthly",
      planExpiresAt: new Date("2027-02-09T23:59:59.999Z"),
      email: "asha@example.com",
      stripeCustomerId: null,
      id: "u1",
      firstName: "Asha",
      lastName: "Rao",
    });
    db.purchase.findFirst.mockResolvedValue({
      id: "p1",
      startsAt: new Date("2027-01-05T09:00:00Z"),
      expiresAt: new Date("2027-02-04T23:59:59.999Z"),
    });
  };

  it("switches renewal off: it stops at the end of the month", async () => {
    onMonthly();
    db.subscription.findFirst.mockResolvedValue({
      id: "sub1",
      stripeSubscriptionId: "sub_stripe_1",
    });
    stripeApi.subscriptions.update.mockResolvedValue({ status: "active" });
    const res = await request(app)
      .post("/api/payments/renewal")
      .set("Cookie", cookie)
      .send({ renew: false });
    expect(res.body).toEqual({ renews: false });
    expect(stripeApi.subscriptions.update).toHaveBeenCalledWith(
      "sub_stripe_1",
      { cancel_at_period_end: true },
    );
    expect(db.subscription.update).toHaveBeenCalledWith({
      where: { id: "sub1" },
      data: { renews: false, status: "active" },
    });
  });

  it("switches renewal on for a plan bought without it: a card is saved first, no charge", async () => {
    onMonthly();
    stripeApi.customers.create.mockResolvedValue({ id: "cus_new" });
    stripeApi.checkout.sessions.create.mockResolvedValue({
      id: "cs_setup",
      url: "https://checkout.stripe.com/c/setup/cs_setup",
    });
    const res = await request(app)
      .post("/api/payments/renewal")
      .set("Cookie", cookie)
      .send({ renew: true });
    expect(res.body).toEqual({
      url: "https://checkout.stripe.com/c/setup/cs_setup",
    });
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { stripeCustomerId: "cus_new" },
    });
    expect(stripeApi.checkout.sessions.create.mock.calls[0][0]).toMatchObject({
      mode: "setup",
      customer: "cus_new",
      metadata: {
        kind: "renewal_setup",
        userId: "u1",
        plan: "monthly",
        purchaseId: "p1",
      },
      success_url: "https://app.example.com/plan?renewal=on",
    });
  });

  it("starts the renewal when the card is saved: first charge when the plan ends", async () => {
    db.purchase.findFirst.mockResolvedValue({
      startsAt: new Date("2027-01-05T09:00:00Z"),
      expiresAt: new Date("2027-02-04T23:59:59.999Z"),
    });
    stripeApi.setupIntents.retrieve.mockResolvedValue({
      payment_method: "pm_1",
    });
    stripeApi.products.retrieve.mockResolvedValue({ id: "dentivara_monthly" });
    stripeApi.subscriptions.create.mockResolvedValue({
      id: "sub_stripe_2",
      status: "trialing",
    });
    await sendEvent(
      "checkout.session.completed",
      {
        id: "cs_setup",
        object: "checkout.session",
        mode: "setup",
        status: "complete",
        customer: "cus_new",
        setup_intent: "seti_1",
        metadata: {
          kind: "renewal_setup",
          userId: "u1",
          plan: "monthly",
          purchaseId: "p1",
        },
      },
      "evt_setup",
    );
    const [params, options] = stripeApi.subscriptions.create.mock.calls[0];
    expect(params).toMatchObject({
      customer: "cus_new",
      default_payment_method: "pm_1",
      items: [
        {
          price_data: {
            currency: "usd",
            product: "dentivara_monthly",
            unit_amount: 20_00,
            recurring: { interval: "month" },
          },
        },
      ],
      // The first charge: the day after the plan's last day.
      trial_end: new Date("2027-02-05T00:00:00Z").getTime() / 1000,
      proration_behavior: "none",
    });
    expect(options).toEqual({ idempotencyKey: "renewal-setup-cs_setup" });
    expect(db.subscription.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          stripeSubscriptionId: "sub_stripe_2",
          status: "trialing",
          anchorAt: new Date("2027-01-05T09:00:00Z"),
          periodsPaid: 1,
        }),
      }),
    );
    // A card save is not a payment: no order is given.
    expect(db.order.updateMany).not.toHaveBeenCalled();
  });

  it("refuses renewal on Free", async () => {
    const res = await request(app)
      .post("/api/payments/renewal")
      .set("Cookie", cookie)
      .send({ renew: true });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("no_plan");
  });
});
