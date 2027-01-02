/**
 * Online orders: the cart becomes an order at today's prices, the applicant pays on Stripe's
 * page, and only once Stripe says it is paid are the plan and services given — once, in the
 * same step as marking the order paid. Every payment try (paid, failed, timed out) is kept.
 */
import type Stripe from "stripe";
import { getPrisma } from "../db.js";
import { env } from "../env.js";
import { Prisma } from "../generated/prisma/client.js";
import { effectivePlan } from "../plans/access.js";
import {
  catalogItem,
  isPaidPlan,
  planEnd,
  PLANS,
  type CatalogItem,
  type PaidPlan,
} from "../plans/catalog.js";
import { asPlanPurchase, runningPlan, syncPlan } from "../plans/queries.js";
import { paymentIntentOf } from "./cancel.js";
import {
  UPGRADES,
  upgradeCreditCents,
  upgradePriceCents,
} from "../plans/refunds.js";
import { CheckoutError, renewalInterval, RENEWS_BY_DEFAULT } from "./common.js";
import { createRenewal, stopRenewals } from "./renewals.js";
import { getStripe, paymentsConfig } from "./stripe.js";

/** A single service bought online is used within this many months. */
export const SERVICE_VALID_MONTHS = 1;

/** Stripe's payment page closes after this long (Stripe's shortest is 30 minutes). */
const CHECKOUT_MINUTES = 31;

/** Stripe shows this by its Pay button (custom_text.submit, at most 1,200 characters). */
export const CHECKOUT_NOTE =
  "After you press Pay, please wait: don't close this page or press Back. You'll be taken back to DentiVara when your payment is done.";

export { CheckoutError, renewalInterval, RENEWS_BY_DEFAULT } from "./common.js";

/**
 * Checks a cart: known items, no repeats, at most one plan, and on a paid plan only an upgrade
 * (Monthly to Yearly, Pro or Premium; Yearly to Pro or Premium; Pro to Premium). There are no
 * downgrades: the plan is cancelled first.
 */
export function checkCart(
  items: CatalogItem[],
  currentPlan: string,
): { item: CatalogItem; name: string; priceCents: number }[] {
  if (new Set(items).size !== items.length) {
    throw new CheckoutError(
      "Each item can be in the cart once.",
      400,
      "duplicate_item",
    );
  }
  const plans = items.filter(isPaidPlan);
  if (plans.length > 1) {
    throw new CheckoutError("Choose one plan at a time.", 400, "one_plan_only");
  }
  if (
    plans.length &&
    currentPlan !== "free" &&
    !UPGRADES[currentPlan as keyof typeof UPGRADES]?.includes(plans[0]!)
  ) {
    throw new CheckoutError(
      currentPlan === plans[0]
        ? "You already have this plan."
        : "That isn't an upgrade from your plan. To move to a smaller plan, cancel yours first.",
      409,
      "not_an_upgrade",
    );
  }
  return items.map((item) => {
    const { name, priceCents } = catalogItem(item)!;
    return { item, name, priceCents };
  });
}

/** The credit an upgrade gets for the plan in use (none once it's cancelled). */
function upgradeFromCredit(
  current: NonNullable<Awaited<ReturnType<typeof runningPlan>>>,
  now: Date,
): number {
  if (current.cancelledAt) return 0;
  return upgradeCreditCents(asPlanPurchase(current), now);
}

/** How many payment pages one account can open: a handful per 10 minutes, and per day. */
export const CHECKOUT_LIMITS = [
  {
    max: 5,
    windowMs: 10 * 60 * 1000,
    message:
      "You've opened the payment page several times in a few minutes. Please wait 10 minutes and try again.",
  },
  {
    max: 20,
    windowMs: 24 * 60 * 60 * 1000,
    message:
      "You've opened the payment page many times today. Please try again tomorrow, or contact us.",
  },
] as const;

/**
 * Starts a checkout: saves the order (prices frozen) and opens a Stripe payment page for it.
 * Returns the page's address. Any of the user's earlier unpaid payment pages are closed, so
 * the same cart can't be paid twice.
 */
export async function startCheckout(
  user: { id: string; email: string },
  items: CatalogItem[],
  /** Renew the plan in the cart automatically (no plan: ignored). Default: the plan's default. */
  renew?: boolean,
  now = new Date(),
) {
  const stripe = getStripe();
  if (!stripe) {
    throw new CheckoutError(
      "Online payments aren't open yet. Please email us.",
      503,
      "payments_off",
    );
  }
  const prisma = getPrisma();
  const account = await prisma.user.findUnique({
    where: { id: user.id },
    select: { plan: true, planExpiresAt: true, stripeCustomerId: true },
  });
  if (!account) throw new CheckoutError("Account not found.", 404, "no_user");
  const lines = checkCart(
    items,
    effectivePlan(account.plan, account.planExpiresAt, now),
  );
  const plan = items.find(isPaidPlan);
  const wantsRenewal = plan ? (renew ?? RENEWS_BY_DEFAULT[plan]) : false;

  // An upgrade: the plan in use is replaced, and its unused months come off the new price.
  const upgradeFrom =
    plan && effectivePlan(account.plan, account.planExpiresAt, now) !== "free"
      ? await runningPlan(user.id, now)
      : null;
  if (upgradeFrom && plan) {
    const credit = upgradeFromCredit(upgradeFrom, now);
    const line = lines.find((l) => l.item === plan)!;
    line.priceCents = upgradePriceCents(plan, credit);
    line.name = `${PLANS[plan].name} (upgrade from ${PLANS[upgradeFrom.item as PaidPlan].name}${credit ? `, ${money(Math.min(credit, PLANS[plan].priceCents))} credit` : ""})`;
  }
  // A plan that renews is a Stripe subscription: Stripe keeps the card and charges each period.
  // An upgrade is paid once at its reduced price, with the card kept; its renewal (at the full
  // price) starts once it's paid.
  const renewing = wantsRenewal && !upgradeFrom;
  const keepCard = wantsRenewal && upgradeFrom !== null;

  // One checkout at a time per user: a second one started at the same instant (two tabs)
  // waits, then closes the first one's payment page, so only one page can ever be paid.
  // The order is saved in the same step: if anything fails, no order is left behind, and a
  // payment page already opened for it is closed.
  let opened: string | null = null;
  try {
    return await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`checkout:${user.id}`}))`;
        // A few payment pages at a time: someone testing stolen cards would open a new page
        // every 10 cards (Stripe closes one after that). Counted under the lock, so parallel
        // requests can't all slip through (QA Payments PY-02).
        for (const limit of CHECKOUT_LIMITS) {
          const recent = await tx.order.count({
            where: {
              userId: user.id,
              createdAt: { gte: new Date(now.getTime() - limit.windowMs) },
            },
          });
          if (recent >= limit.max) {
            throw new CheckoutError(limit.message, 429, "too_many_checkouts");
          }
        }
        // Close the user's earlier payment pages that weren't paid.
        const open = await tx.order.findMany({
          where: {
            userId: user.id,
            status: "pending",
            stripeSessionId: { not: null },
          },
          select: { id: true, stripeSessionId: true },
        });
        for (const order of open) {
          try {
            await stripe.checkout.sessions.expire(order.stripeSessionId!);
          } catch {
            // Already paid, closed or gone: the webhook (or the next look) settles it.
          }
        }

        const { testMode } = paymentsConfig();
        const order = await tx.order.create({
          data: {
            userId: user.id,
            email: user.email,
            totalCents: lines.reduce((sum, line) => sum + line.priceCents, 0),
            testMode,
            ...(upgradeFrom &&
              plan && {
                upgradeFromId: upgradeFrom.id,
                creditCents: Math.min(
                  upgradeFromCredit(upgradeFrom, now),
                  PLANS[plan].priceCents,
                ),
                renewAfterPaid: keepCard,
              }),
            items: { create: lines },
          },
          select: { id: true },
        });

        // If this fails, the order is undone with the transaction.
        const session = await stripe.checkout.sessions.create(
          {
            // Prices are set in US dollars, but Stripe's page shows them in the payer's own
            // currency (rupees in India) and charges that, at a rate fixed for the payment
            // (Stripe "Adaptive Pricing"). The session, refunds and our records stay in US
            // dollars: Stripe converts refunds back at the same rate.
            adaptive_pricing: { enabled: true },
            // Their Stripe customer record once they have one (so a saved card stays with them).
            ...(account.stripeCustomerId
              ? { customer: account.stripeCustomerId }
              : { customer_email: user.email }),
            client_reference_id: order.id,
            metadata: { orderId: order.id },
            ...(renewing
              ? {
                  mode: "subscription" as const,
                  subscription_data: {
                    metadata: {
                      orderId: order.id,
                      userId: user.id,
                      plan: plan!,
                    },
                  },
                }
              : {
                  mode: "payment" as const,
                  payment_intent_data: {
                    metadata: { orderId: order.id },
                    // Keep the card for the upgraded plan's renewal.
                    ...(keepCard && {
                      setup_future_usage: "off_session" as const,
                    }),
                  },
                  ...(!account.stripeCustomerId && {
                    customer_creation: "always" as const,
                  }),
                }),
            line_items: lines.map((line) => ({
              quantity: 1,
              price_data: {
                currency: "usd",
                unit_amount: line.priceCents,
                product_data: { name: line.name },
                // The renewing plan is charged again every month or year; services once.
                ...(renewing &&
                  isPaidPlan(line.item) && {
                    recurring: { interval: renewalInterval(line.item) },
                  }),
              },
            })),
            expires_at:
              Math.floor(now.getTime() / 1000) + CHECKOUT_MINUTES * 60,
            success_url: `${env.APP_URL}/plan?order=${order.id}&paid=1`,
            cancel_url: `${env.APP_URL}/plan?order=${order.id}&cancelled=1`,
            // Shown by Stripe next to its Pay button: stay put until DentiVara opens again.
            custom_text: { submit: { message: CHECKOUT_NOTE } },
          },
          { idempotencyKey: `checkout-${order.id}` },
        );
        opened = session.id;
        await tx.order.update({
          where: { id: order.id },
          data: { stripeSessionId: session.id },
        });
        return { orderId: order.id, url: session.url! };
      },
      // Stripe answers in a second or two; a user's second checkout waits for the first.
      { maxWait: 15_000, timeout: 30_000 },
    );
  } catch (error) {
    if (opened) {
      await stripe.checkout.sessions.expire(opened).catch(() => undefined);
    }
    throw error;
  }
}

/** The card brand and last 4 digits of a payment, if Stripe has them. */
async function cardOf(
  paymentIntent: string | Stripe.PaymentIntent | null,
): Promise<{ cardBrand: string | null; cardLast4: string | null }> {
  const none = { cardBrand: null, cardLast4: null };
  const stripe = getStripe();
  if (!paymentIntent || !stripe) return none;
  try {
    const intent =
      typeof paymentIntent === "string"
        ? await stripe.paymentIntents.retrieve(paymentIntent, {
            expand: ["latest_charge"],
          })
        : paymentIntent;
    const charge = intent.latest_charge;
    const card =
      charge && typeof charge !== "string"
        ? charge.payment_method_details?.card
        : null;
    return { cardBrand: card?.brand ?? null, cardLast4: card?.last4 ?? null };
  } catch {
    return none;
  }
}

function money(cents: number) {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
}

export type FulfilResult =
  | { result: "given"; userId: string | null; detail: string }
  | { result: "already" | "unknown_order" | "not_paid" }
  | { result: "review"; detail: string };

/**
 * Stripe says a checkout was paid: marks the order paid and gives its plan and services, all
 * in one step and only once (a repeated message, or the return page and the webhook arriving
 * together, change nothing). If the amount paid isn't the order's total, nothing is given and
 * the order is set aside for a look ("review").
 */
export async function fulfilCheckout(
  session: Stripe.Checkout.Session,
  now = new Date(),
): Promise<FulfilResult> {
  const prisma = getPrisma();
  const orderId = session.metadata?.orderId ?? session.client_reference_id;
  if (!orderId) return { result: "unknown_order" };
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { items: true },
  });
  if (!order) return { result: "unknown_order" };
  if (order.status === "paid") return { result: "already" };
  if (session.payment_status !== "paid") return { result: "not_paid" };

  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : (session.payment_intent?.id ?? null);

  if (
    session.amount_total !== order.totalCents ||
    session.currency !== order.currency
  ) {
    await prisma.order.update({
      where: { id: order.id },
      data: { status: "review", stripePaymentIntentId: paymentIntentId },
    });
    return {
      result: "review",
      detail: `Order ${order.id}: paid ${session.amount_total} ${session.currency}, expected ${order.totalCents} ${order.currency}`,
    };
  }

  const card = await cardOf(session.payment_intent);
  const idOf = (value: string | { id: string } | null) =>
    typeof value === "string" ? value : (value?.id ?? null);
  const customerId = idOf(session.customer);
  const subscriptionId = idOf(session.subscription);
  const invoiceId = idOf(session.invoice);
  const plan = order.items.map((line) => line.item).find(isPaidPlan);
  const given = await prisma.$transaction(async (tx) => {
    // A plan paid while another plan is already running (two payment pages open at once, both
    // paid): nothing is given, and the payment is refunded in full below. Payments for one
    // user's plans are checked one at a time, so two arriving together can't both pass.
    if (plan && order.userId) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`plan:${order.userId}`}))`;
      const running = await runningPlan(order.userId, now, tx);
      if (running && running.id !== order.upgradeFromId) {
        const setAside = await tx.order.updateMany({
          where: { id: order.id, status: { in: ["pending", "expired"] } },
          data: {
            status: "review",
            stripePaymentIntentId: paymentIntentId,
            stripeInvoiceId: invoiceId,
          },
        });
        return setAside.count > 0 ? ("duplicate" as const) : false;
      }
    }
    // Only one caller can move it from unpaid to paid.
    const claimed = await tx.order.updateMany({
      where: { id: order.id, status: { in: ["pending", "expired"] } },
      data: {
        status: "paid",
        paidAt: now,
        fulfilledAt: now,
        stripePaymentIntentId: paymentIntentId,
      },
    });
    if (claimed.count === 0) return false;
    if (order.userId && customerId) {
      await tx.user.updateMany({
        where: { id: order.userId, stripeCustomerId: null },
        data: { stripeCustomerId: customerId },
      });
    }
    // A renewing plan: remember it, so each renewal adds the next period.
    if (subscriptionId && plan) {
      const subscription = await tx.subscription.upsert({
        where: { stripeSubscriptionId: subscriptionId },
        create: {
          userId: order.userId,
          plan,
          stripeSubscriptionId: subscriptionId,
          status: "active",
          renews: true,
          anchorAt: now,
          periodsPaid: 1,
        },
        update: {},
        select: { id: true },
      });
      await tx.order.update({
        where: { id: order.id },
        data: { subscriptionId: subscription.id, stripeInvoiceId: invoiceId },
      });
    }
    // An upgrade replaces the plan in use: it ends now.
    if (order.upgradeFromId && order.userId) {
      await tx.purchase.updateMany({
        where: { id: order.upgradeFromId, userId: order.userId, endedAt: null },
        data: { endedAt: now },
      });
    }
    // (No account: it was deleted before the payment came through. The payment is kept.)
    await tx.purchase.createMany({
      data: (order.userId ? order.items : []).map((line) => ({
        userId: order.userId!,
        item: line.item,
        priceCents: line.priceCents,
        startsAt: now,
        // A month runs to the day before the same date next month.
        expiresAt: isPaidPlan(line.item)
          ? planEnd(now, PLANS[line.item].months)
          : planEnd(now, SERVICE_VALID_MONTHS),
        source: "stripe",
        orderId: order.id,
      })),
      skipDuplicates: true,
    });
    await tx.paymentAttempt.createMany({
      data: [
        {
          orderId: order.id,
          status: "succeeded",
          amountCents: order.totalCents,
          stripePaymentIntentId: paymentIntentId,
          // One successful attempt per order, whichever way we heard of it.
          stripeEventId: `paid:${order.id}`,
          ...card,
        },
      ],
      skipDuplicates: true,
    });
    if (order.userId) await syncPlan(order.userId, now, tx);
    return true;
  });
  if (!given) return { result: "already" };
  if (given === "duplicate") {
    const refunded = await refundDuplicate(order, subscriptionId);
    return {
      result: "review",
      detail: `Order ${order.id}: a second plan payment while a plan was already running. Nothing given; ${money(order.totalCents)} refund ${refunded}.`,
    };
  }
  if (order.upgradeFromId && order.userId) {
    await afterUpgrade(order, session, customerId, plan, now);
  }
  const names = order.items.map((line) => line.name).join(", ");
  return {
    result: "given",
    userId: order.userId,
    detail: `${names}: ${money(order.totalCents)}${order.testMode ? " (test)" : ""}`,
  };
}

/**
 * Gives back a whole payment that bought nothing (a second plan while one was running): stops
 * its renewal, if it started one, and refunds the full amount to the card. Returns the refund's
 * status. A refund Stripe refuses stays "failed" for a super admin to follow up.
 */
async function refundDuplicate(
  order: { id: string; totalCents: number },
  subscriptionId: string | null,
): Promise<string> {
  const prisma = getPrisma();
  const stripe = getStripe();
  const refund = await prisma.refund.create({
    data: { orderId: order.id, amountCents: order.totalCents },
    select: { id: true },
  });
  if (!stripe) return "pending";
  try {
    if (subscriptionId) await stripe.subscriptions.cancel(subscriptionId);
    const saved = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: { stripePaymentIntentId: true, stripeInvoiceId: true },
    });
    const paymentIntent = await paymentIntentOf(stripe, saved);
    if (!paymentIntent) throw new Error("No Stripe payment for this order.");
    const sent = await stripe.refunds.create(
      {
        payment_intent: paymentIntent,
        amount: order.totalCents,
        reason: "duplicate",
        metadata: { refundId: refund.id, orderId: order.id },
      },
      { idempotencyKey: `refund-${refund.id}` },
    );
    const status =
      sent.status === "succeeded"
        ? "succeeded"
        : sent.status === "failed" || sent.status === "canceled"
          ? "failed"
          : "pending";
    await prisma.refund.update({
      where: { id: refund.id },
      data: { stripeRefundId: sent.id, status },
    });
    return status;
  } catch (error) {
    await prisma.refund.update({
      where: { id: refund.id },
      data: {
        status: "failed",
        failureMessage: (error instanceof Error
          ? error.message
          : String(error)
        ).slice(0, 300),
      },
    });
    console.error("Could not refund a second plan payment", error);
    return "failed";
  }
}

/**
 * After an upgrade is paid: the replaced plan's renewal stops (nothing more is charged for it),
 * and the new plan's renewal starts if it was asked for, with the card just used. A failure
 * here doesn't undo the upgrade; it's logged, and renewal can be switched on from My plan.
 */
async function afterUpgrade(
  order: {
    id: string;
    userId: string | null;
    upgradeFromId: string | null;
    renewAfterPaid: boolean;
  },
  session: Stripe.Checkout.Session,
  customerId: string | null,
  plan: PaidPlan | undefined,
  now: Date,
) {
  const userId = order.userId!;
  const stripe = getStripe();
  try {
    const prisma = getPrisma();
    const old = await prisma.purchase.findUnique({
      where: { id: order.upgradeFromId! },
      select: { item: true },
    });
    if (old && isPaidPlan(old.item)) {
      await stopRenewals(userId, { plan: old.item });
    }
    if (!order.renewAfterPaid || !plan || !stripe || !customerId) return;
    const purchase = await prisma.purchase.findFirst({
      where: { orderId: order.id, item: plan },
      select: { startsAt: true, expiresAt: true },
    });
    const intentId =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent?.id;
    if (!purchase?.expiresAt || !intentId) return;
    const intent = await stripe.paymentIntents.retrieve(intentId);
    const paymentMethod =
      typeof intent.payment_method === "string"
        ? intent.payment_method
        : intent.payment_method?.id;
    if (!paymentMethod) return;
    await createRenewal(stripe, {
      userId,
      plan,
      purchase: { startsAt: purchase.startsAt, expiresAt: purchase.expiresAt },
      customer: customerId,
      paymentMethod,
      idempotencyKey: `renewal-upgrade-${order.id}`,
    });
    await syncPlan(userId, now);
  } catch (error) {
    console.error("Could not finish the upgrade's renewal steps", error);
  }
}

/** A payment page closed or timed out unpaid. */
export async function expireCheckout(
  session: Stripe.Checkout.Session,
  eventId: string,
) {
  const prisma = getPrisma();
  const orderId = session.metadata?.orderId ?? session.client_reference_id;
  if (!orderId) return;
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { id: true, status: true, totalCents: true },
  });
  if (!order || order.status !== "pending") return;
  await prisma.$transaction([
    prisma.order.updateMany({
      where: { id: order.id, status: "pending" },
      data: { status: "expired" },
    }),
    prisma.paymentAttempt.createMany({
      data: [
        {
          orderId: order.id,
          status: "expired",
          amountCents: order.totalCents,
          stripeEventId: eventId,
        },
      ],
      skipDuplicates: true,
    }),
  ]);
}

/**
 * A card payment failed (declined, not enough money, wrong code…). The order stays open, so
 * the applicant can try another card on the same page. Returns the user and reason, or null.
 */
export async function recordFailedPayment(
  intent: Stripe.PaymentIntent,
  eventId: string,
) {
  const prisma = getPrisma();
  const orderId = intent.metadata?.orderId;
  if (!orderId) return null;
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { id: true, userId: true },
  });
  if (!order) return null;
  const error = intent.last_payment_error;
  const source = error?.source;
  const card =
    error?.payment_method?.card ??
    (source && "brand" in source ? source : null);
  await prisma.paymentAttempt.createMany({
    data: [
      {
        orderId: order.id,
        status: "failed",
        amountCents: intent.amount,
        failureCode: error?.decline_code ?? error?.code ?? null,
        failureMessage: error?.message?.slice(0, 300) ?? null,
        cardBrand: card?.brand ?? null,
        cardLast4: card?.last4 ?? null,
        stripePaymentIntentId: intent.id,
        stripeEventId: eventId,
      },
    ],
    skipDuplicates: true,
  });
  return {
    userId: order.userId,
    reason: error?.decline_code ?? error?.code ?? "failed",
  };
}

/**
 * An order as its owner sees it (the page they return to after paying). If it's still unpaid,
 * Stripe is asked directly, so a payment whose webhook is late or lost is still given.
 * Null if it isn't theirs.
 */
export async function orderForUser(
  userId: string,
  orderId: string,
  now = new Date(),
) {
  const prisma = getPrisma();
  const select = {
    id: true,
    status: true,
    totalCents: true,
    testMode: true,
    stripeSessionId: true,
    paidAt: true,
    items: { select: { item: true, name: true, priceCents: true } },
  } satisfies Prisma.OrderSelect;
  let order = await prisma.order.findFirst({
    where: { id: orderId, userId },
    select,
  });
  if (!order) return null;
  let given: FulfilResult | null = null;
  const stripe = getStripe();
  if (order.status === "pending" && order.stripeSessionId && stripe) {
    try {
      const session = await stripe.checkout.sessions.retrieve(
        order.stripeSessionId,
      );
      if (session.status === "complete") {
        given = await fulfilCheckout(session, now);
      } else if (session.status === "expired") {
        await expireCheckout(session, `expired:${order.id}`);
      }
      order = (await prisma.order.findFirst({
        where: { id: orderId, userId },
        select,
      }))!;
    } catch (error) {
      console.error("Could not check the order with Stripe", error);
    }
  }
  const { stripeSessionId: _session, ...shown } = order;
  void _session;
  return { order: shown, given };
}
