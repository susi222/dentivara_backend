/**
 * Automatic renewal of plans. A renewing plan is a Stripe subscription: Stripe keeps the card
 * and charges it when each period ends; DentiVara then adds the next period (a month runs to
 * the day before the same date next month, counted from the day the plan first started).
 *
 * - Bought with renewal on: Stripe Checkout makes the subscription (src/payments/orders.ts).
 * - Switched off: it stops at the end of the period it's in ("cancel at period end").
 * - Switched on for a plan bought without renewal: the applicant saves a card on Stripe's page,
 *   with no charge; the first renewal is when the plan ends.
 */
import type Stripe from "stripe";
import { getPrisma } from "../db.js";
import { env } from "../env.js";
import { Prisma } from "../generated/prisma/client.js";
import { effectivePlan } from "../plans/access.js";
import {
  addMonths,
  dayStart,
  isPaidPlan,
  planEnd,
  PLANS,
  type PaidPlan,
} from "../plans/catalog.js";
import { RENEWING_STATUSES, syncPlan } from "../plans/queries.js";
import { CheckoutError, renewalInterval } from "./common.js";
import { getStripe, paymentsConfig } from "./stripe.js";

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : (value?.id ?? null);

/** The renewing plan an invoice belongs to (Stripe's subscription id), if any. */
function subscriptionOf(invoice: Stripe.Invoice) {
  const details = invoice.parent?.subscription_details;
  return {
    id: idOf(details?.subscription),
    metadata: details?.metadata ?? {},
  };
}

/** The user's plan in use and the purchase that runs it now, or null on Free. */
async function currentPlan(userId: string, now: Date) {
  const prisma = getPrisma();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      plan: true,
      planExpiresAt: true,
      email: true,
      stripeCustomerId: true,
    },
  });
  if (!user) return null;
  const plan = effectivePlan(user.plan, user.planExpiresAt, now);
  if (!isPaidPlan(plan)) return null;
  const purchase = await prisma.purchase.findFirst({
    where: { userId, item: plan, endedAt: null, startsAt: { lte: now } },
    orderBy: { expiresAt: "desc" },
    select: { id: true, startsAt: true, expiresAt: true, cancelledAt: true },
  });
  if (!purchase?.expiresAt) return null;
  return {
    user,
    plan,
    purchase: { ...purchase, expiresAt: purchase.expiresAt },
  };
}

/**
 * Switches automatic renewal of the user's plan on or off. Returns { renews } when done, or
 * { url } when the applicant must first save a card on Stripe's page (switching on a plan that
 * was bought without renewal).
 */
export async function setRenewal(
  userId: string,
  renew: boolean,
  now = new Date(),
): Promise<{ renews: boolean } | { url: string }> {
  const stripe = getStripe();
  if (!stripe) {
    throw new CheckoutError(
      "Online payments aren't open yet. Please email us.",
      503,
      "payments_off",
    );
  }
  const current = await currentPlan(userId, now);
  if (!current) {
    throw new CheckoutError(
      "You don't have a paid plan to renew.",
      409,
      "no_plan",
    );
  }
  if (renew && current.purchase.cancelledAt) {
    throw new CheckoutError(
      "This plan is cancelled, so it can't renew. You can buy a new plan when it ends.",
      409,
      "cancelled",
    );
  }
  const prisma = getPrisma();
  const subscription = await prisma.subscription.findFirst({
    where: { userId, plan: current.plan, status: { in: RENEWING_STATUSES } },
    orderBy: { createdAt: "desc" },
    select: { id: true, stripeSubscriptionId: true },
  });

  if (subscription) {
    const updated = await stripe.subscriptions.update(
      subscription.stripeSubscriptionId,
      { cancel_at_period_end: !renew },
    );
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: { renews: renew, status: updated.status },
    });
    await syncPlan(userId, now);
    return { renews: renew };
  }
  if (!renew) return { renews: false };

  // Switching on a plan bought without renewal: save a card first (no charge now).
  let customer = current.user.stripeCustomerId;
  if (!customer) {
    customer = (
      await stripe.customers.create(
        { email: current.user.email, metadata: { userId } },
        { idempotencyKey: `customer-${userId}` },
      )
    ).id;
    await prisma.user.update({
      where: { id: userId },
      data: { stripeCustomerId: customer },
    });
  }
  const session = await stripe.checkout.sessions.create({
    mode: "setup",
    currency: "usd",
    customer,
    metadata: {
      kind: "renewal_setup",
      userId,
      plan: current.plan,
      purchaseId: current.purchase.id,
    },
    success_url: `${env.APP_URL}/plan?renewal=on`,
    cancel_url: `${env.APP_URL}/plan?renewal=cancelled`,
  });
  return { url: session.url! };
}

/** Stripe's product for a plan (made the first time it's needed). */
async function planProduct(stripe: Stripe, plan: PaidPlan): Promise<string> {
  const id = `dentivara_${plan}`;
  try {
    return (await stripe.products.retrieve(id)).id;
  } catch {
    return (
      await stripe.products.create(
        { id, name: `${PLANS[plan].name} plan` },
        { idempotencyKey: `product-${id}` },
      )
    ).id;
  }
}

/**
 * The card was saved to switch renewal on: starts the subscription, with its first charge
 * when the plan in use ends (Stripe calls the time until then a trial; nothing is charged).
 */
export async function startRenewalFromSetup(
  session: Stripe.Checkout.Session,
  now = new Date(),
): Promise<{ userId: string; plan: PaidPlan } | null> {
  const stripe = getStripe();
  const { userId, plan, purchaseId } = session.metadata ?? {};
  if (!stripe || !userId || !plan || !isPaidPlan(plan) || !purchaseId) {
    return null;
  }
  const prisma = getPrisma();
  const already = await prisma.subscription.findFirst({
    where: { userId, plan, status: { in: RENEWING_STATUSES } },
    select: { id: true },
  });
  const purchase = await prisma.purchase.findFirst({
    where: { id: purchaseId, userId, endedAt: null },
    select: { startsAt: true, expiresAt: true },
  });
  if (already || !purchase?.expiresAt) return null;
  const firstCharge = new Date(purchase.expiresAt.getTime() + 1);
  if (firstCharge.getTime() <= now.getTime()) return null;

  const setupIntent =
    typeof session.setup_intent === "string"
      ? await stripe.setupIntents.retrieve(session.setup_intent)
      : session.setup_intent;
  const paymentMethod = idOf(setupIntent?.payment_method);
  const customer = idOf(session.customer);
  if (!paymentMethod || !customer) return null;
  await createRenewal(stripe, {
    userId,
    plan,
    purchase: { startsAt: purchase.startsAt, expiresAt: purchase.expiresAt },
    customer,
    paymentMethod,
    idempotencyKey: `renewal-setup-${session.id}`,
  });
  await syncPlan(userId, now);
  return { userId, plan };
}

/**
 * Starts automatic renewal of a plan the user already has, with the card they saved: the
 * first charge is when the plan ends (Stripe calls the time until then a trial; nothing is
 * charged now). Used after saving a card to switch renewal on, and after an upgrade.
 */
export async function createRenewal(
  stripe: Stripe,
  input: {
    userId: string;
    plan: PaidPlan;
    purchase: { startsAt: Date; expiresAt: Date };
    customer: string;
    paymentMethod: string;
    idempotencyKey: string;
  },
) {
  const { userId, plan, purchase, customer, paymentMethod } = input;
  const firstCharge = new Date(purchase.expiresAt.getTime() + 1);
  await stripe.customers.update(customer, {
    invoice_settings: { default_payment_method: paymentMethod },
  });
  const subscription = await stripe.subscriptions.create(
    {
      customer,
      default_payment_method: paymentMethod,
      items: [
        {
          price_data: {
            currency: "usd",
            product: await planProduct(stripe, plan),
            unit_amount: PLANS[plan].priceCents,
            recurring: { interval: renewalInterval(plan) },
          },
        },
      ],
      trial_end: Math.floor(firstCharge.getTime() / 1000),
      proration_behavior: "none",
      metadata: { userId, plan },
    },
    { idempotencyKey: input.idempotencyKey },
  );
  await getPrisma().subscription.upsert({
    where: { stripeSubscriptionId: subscription.id },
    create: {
      userId,
      plan,
      stripeSubscriptionId: subscription.id,
      status: subscription.status,
      renews: true,
      anchorAt: purchase.startsAt,
      periodsPaid: 1,
    },
    update: {},
  });
}

/**
 * Stops automatic renewal of the user's plan (`plan`, or every plan) in Stripe and here:
 * `atPeriodEnd` lets the period that's paid run on (Monthly cancelled), otherwise it stops now
 * (a plan cancelled with a refund, ended by an admin, or replaced by an upgrade). Nothing more
 * is charged either way. Returns how many were stopped.
 */
export async function stopRenewals(
  userId: string,
  options: { plan?: PaidPlan; atPeriodEnd?: boolean } = {},
): Promise<number> {
  const prisma = getPrisma();
  const rows = await prisma.subscription.findMany({
    where: {
      userId,
      status: { in: RENEWING_STATUSES },
      ...(options.plan && { plan: options.plan }),
    },
    select: { id: true, stripeSubscriptionId: true },
  });
  if (!rows.length) return 0;
  const stripe = getStripe();
  if (!stripe) {
    throw new CheckoutError(
      "Online payments are off, so the renewal can't be stopped in Stripe.",
      503,
      "payments_off",
    );
  }
  for (const row of rows) {
    const updated = options.atPeriodEnd
      ? await stripe.subscriptions.update(row.stripeSubscriptionId, {
          cancel_at_period_end: true,
        })
      : await stripe.subscriptions.cancel(row.stripeSubscriptionId);
    await prisma.subscription.update({
      where: { id: row.id },
      data: { renews: false, status: updated.status },
    });
  }
  return rows.length;
}

function money(cents: number) {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
}

/**
 * Stripe charged a renewal: adds the next period (to the day before the same date next month
 * or year, counted from the first period's start). Only once per invoice, however many times
 * Stripe sends it. Returns the user and what was renewed, or null when there's nothing to do.
 */
export async function renewFromInvoice(
  invoice: Stripe.Invoice,
  now = new Date(),
): Promise<{ userId: string | null; detail: string } | null> {
  // The first payment is handled at checkout; a $0 invoice is the start of a trial.
  if (invoice.billing_reason !== "subscription_cycle") return null;
  if (!invoice.amount_paid) return null;
  const { id: stripeSubscriptionId } = subscriptionOf(invoice);
  if (!stripeSubscriptionId || !invoice.id) return null;
  const prisma = getPrisma();
  const subscription = await prisma.subscription.findUnique({
    where: { stripeSubscriptionId },
  });
  if (!subscription || !isPaidPlan(subscription.plan)) return null;
  const plan = subscription.plan;
  const months = PLANS[plan].months;
  const period = subscription.periodsPaid;
  const startsAt = dayStart(addMonths(subscription.anchorAt, period * months));
  const expiresAt = planEnd(subscription.anchorAt, (period + 1) * months);
  const email = subscription.userId
    ? ((
        await prisma.user.findUnique({
          where: { id: subscription.userId },
          select: { email: true },
        })
      )?.email ?? "")
    : "";

  try {
    await prisma.$transaction(async (tx) => {
      // Moves the count on only once (two copies of the message can't both add a period).
      const moved = await tx.subscription.updateMany({
        where: { id: subscription.id, periodsPaid: period },
        data: { periodsPaid: period + 1, status: "active" },
      });
      if (moved.count === 0) throw new AlreadyRenewed();
      const order = await tx.order.create({
        data: {
          userId: subscription.userId,
          email,
          kind: "renewal",
          status: "paid",
          totalCents: invoice.amount_paid,
          currency: invoice.currency,
          testMode: paymentsConfig().testMode,
          stripeInvoiceId: invoice.id,
          subscriptionId: subscription.id,
          paidAt: now,
          fulfilledAt: now,
          items: {
            create: [
              {
                item: plan,
                name: PLANS[plan].name,
                priceCents: invoice.amount_paid,
              },
            ],
          },
        },
        select: { id: true },
      });
      if (subscription.userId) {
        await tx.purchase.create({
          data: {
            userId: subscription.userId,
            item: plan,
            priceCents: invoice.amount_paid,
            startsAt,
            expiresAt,
            source: "stripe",
            orderId: order.id,
          },
        });
      }
      await tx.paymentAttempt.create({
        data: {
          orderId: order.id,
          status: "succeeded",
          amountCents: invoice.amount_paid,
          stripeEventId: `paid:${order.id}`,
        },
      });
      if (subscription.userId) await syncPlan(subscription.userId, now, tx);
    });
  } catch (error) {
    if (error instanceof AlreadyRenewed) return null;
    // The same invoice twice: the unique invoice id stops the second.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return null;
    }
    throw error;
  }
  return {
    userId: subscription.userId,
    detail: `${PLANS[plan].name} renewed: ${money(invoice.amount_paid)}${paymentsConfig().testMode ? " (test)" : ""}`,
  };
}

class AlreadyRenewed extends Error {}

/**
 * Stripe couldn't take a payment for a renewing plan (a renewal, or the first payment at
 * checkout). Kept as a failed attempt; Stripe tries the card again, and the plan stays open
 * for a few days meanwhile. Returns the user, or null.
 */
export async function recordFailedInvoice(
  invoice: Stripe.Invoice,
  eventId: string,
): Promise<{ userId: string | null; reason: string } | null> {
  const { id: stripeSubscriptionId, metadata } = subscriptionOf(invoice);
  if (!invoice.id) return null;
  const prisma = getPrisma();
  let orderId: string | null = null;
  let userId: string | null = null;

  if (invoice.billing_reason === "subscription_create" && metadata.orderId) {
    // The first payment, on Stripe's checkout page.
    const order = await prisma.order.findUnique({
      where: { id: metadata.orderId },
      select: { id: true, userId: true },
    });
    orderId = order?.id ?? null;
    userId = order?.userId ?? null;
  } else if (
    invoice.billing_reason === "subscription_cycle" &&
    stripeSubscriptionId
  ) {
    const subscription = await prisma.subscription.findUnique({
      where: { stripeSubscriptionId },
      select: { id: true, userId: true, plan: true },
    });
    if (!subscription || !isPaidPlan(subscription.plan)) return null;
    userId = subscription.userId;
    const email = userId
      ? ((
          await prisma.user.findUnique({
            where: { id: userId },
            select: { email: true },
          })
        )?.email ?? "")
      : "";
    const order = await prisma.order.upsert({
      where: { stripeInvoiceId: invoice.id },
      create: {
        userId,
        email,
        kind: "renewal",
        totalCents: invoice.amount_due,
        currency: invoice.currency,
        testMode: paymentsConfig().testMode,
        stripeInvoiceId: invoice.id,
        subscriptionId: subscription.id,
        items: {
          create: [
            {
              item: subscription.plan,
              name: PLANS[subscription.plan].name,
              priceCents: invoice.amount_due,
            },
          ],
        },
      },
      update: {},
      select: { id: true },
    });
    orderId = order.id;
  }
  if (!orderId) return null;
  await prisma.paymentAttempt.createMany({
    data: [
      {
        orderId,
        status: "failed",
        amountCents: invoice.amount_due,
        failureCode: "renewal_payment_failed",
        failureMessage:
          invoice.billing_reason === "subscription_cycle"
            ? "The renewal payment failed. Stripe will try the card again."
            : "The first payment failed on Stripe's page.",
        stripeEventId: eventId,
      },
    ],
    skipDuplicates: true,
  });
  return {
    userId,
    reason:
      invoice.billing_reason === "subscription_cycle"
        ? "renewal payment failed"
        : "payment failed",
  };
}

/**
 * Stripe says a renewing plan changed (switched off or on in Stripe, a payment being retried,
 * given up, or ended): keeps our copy in step and sets the user's plan again.
 */
export async function syncSubscription(
  subscription: Stripe.Subscription,
  now = new Date(),
) {
  const prisma = getPrisma();
  const row = await prisma.subscription.findUnique({
    where: { stripeSubscriptionId: subscription.id },
    select: { id: true, userId: true },
  });
  if (!row) return;
  const stillRenews =
    !subscription.cancel_at_period_end &&
    RENEWING_STATUSES.includes(subscription.status);
  await prisma.subscription.update({
    where: { id: row.id },
    data: { status: subscription.status, renews: stillRenews },
  });
  if (row.userId) await syncPlan(row.userId, now);
}
